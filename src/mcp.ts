import { createInterface } from "node:readline";
import { apiUrl, checkApiUrl, isPrintableKey, readConfig, resolveKey, VERSION } from "./client.js";

export function mcpUrl(): string {
  return process.env.MINDTHREAD_MCP_URL ||
    (!process.env.MINDTHREAD_API_URL && readConfig().mcpUrl) ||
    new URL("/api/mcp", checkApiUrl(apiUrl())).href;
}

type Message = Record<string, any>;
export class McpError extends Error {
  constructor(readonly status = 0) {
    super(status === 401 || status === 403
      ? "Check the connection and its permissions in MindThread Settings. Run mindthread init --login to sign in again."
      : "Check the network and MINDTHREAD_MCP_URL, then run mindthread doctor.");
  }
}

// Streamable HTTP servers can send the reply as JSON or as a server-sent event.
async function reply(res: Response, id: unknown): Promise<Message> {
  if (!res.headers.get("content-type")?.includes("text/event-stream")) return await res.json() as Message;
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop()!;
      for (const event of events) {
        const data = event.split(/\r?\n/).filter(l => l.startsWith("data:")).map(l => l.slice(5)).join("\n");
        if (data && JSON.parse(data)?.id === id) return JSON.parse(data);
      }
      if (chunk.done) throw new McpError();
    }
  } finally { void reader.cancel().catch(() => {}); }
}

export class McpSession {
  private session?: string;
  private version?: string;
  private nextId = 1;
  constructor(private readonly key?: string, private readonly url = mcpUrl(), private readonly timeout = 20000) {}

  async send(message: Message): Promise<Message | undefined> {
    const target = checkApiUrl(this.url, "MCP endpoint");
    const headers: Record<string, string> = { Accept: "application/json, text/event-stream", "Content-Type": "application/json" };
    if (this.key) {
      if (!isPrintableKey(this.key)) throw new McpError(401);
      headers.Authorization = `Bearer ${this.key}`;
    }
    if (this.session) headers["Mcp-Session-Id"] = this.session;
    if (this.version) headers["MCP-Protocol-Version"] = this.version;
    try {
      const res = await fetch(target, { method: "POST", redirect: "error", headers,
        body: JSON.stringify(message), signal: AbortSignal.timeout(Number(process.env.MINDTHREAD_TIMEOUT_MS) || this.timeout) });
      if (!res.ok) {
        await res.body?.cancel();
        throw new McpError(res.status);
      }
      if (message.id === undefined) {
        await res.body?.cancel();
        return;
      }
      const data = await reply(res, message.id);
      if (!data || data.id !== message.id || data.jsonrpc !== "2.0") throw new McpError();
      if (message.method === "initialize") {
        this.session = res.headers.get("mcp-session-id") ?? undefined;
        this.version = data.result?.protocolVersion;
      }
      return data;
    } catch (e) { throw e instanceof McpError ? e : new McpError(); }
  }

  async call(name: string): Promise<Message> {
    if (this.nextId === 1) {
      const init = await this.send({ jsonrpc: "2.0", id: this.nextId++, method: "initialize",
        params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "mindthread-cli", version: VERSION } } });
      if (!init?.result) throw new McpError();
      await this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    }
    const response = await this.send({ jsonrpc: "2.0", id: this.nextId++, method: "tools/call", params: { name, arguments: {} } });
    const result = response?.result;
    let body = result?.structuredContent;
    if (!body && result?.content?.[0]?.type === "text") {
      try { body = JSON.parse(result.content[0].text); } catch { /* Plain text tool result */ }
    }
    if (!result || response?.error || result.isError || body?.error || body?.ok === false) {
      throw new McpError(["unauthorized", "key_disabled"].includes(body?.error?.code) ? 401 : body?.error?.code === "insufficient_scope" ? 403 : 0);
    }
    return body?.data ?? body ?? {};
  }
}

// Keep the bearer token in the CLI config. Forward tool discovery and calls
// to the hosted server so clients can use newly added tools immediately.
export async function serveMcp(stdin: NodeJS.ReadableStream = process.stdin, stdout: Pick<NodeJS.WritableStream, "write"> = process.stdout): Promise<void> {
  const input = createInterface({ input: stdin, crlfDelay: Infinity });
  let session: McpSession | undefined;
  let current: string | undefined;
  for await (const line of input) {
    let message: Message | undefined;
    try {
      message = JSON.parse(line);
      if (!message || message.jsonrpc !== "2.0") throw Error();
      const { key } = resolveKey();
      if (!key || (session && current !== key)) throw Error();
      current = key;
      session ??= new McpSession(key, mcpUrl(), 310000);
      const data = await session.send(message);
      if (data) stdout.write(JSON.stringify(data).split(key).join("[redacted]") + "\n");
    } catch {
      if (message && message.id === undefined) continue;
      stdout.write(JSON.stringify({ jsonrpc: "2.0", id: message?.id ?? null,
        error: { code: -32603, message: "Run mindthread doctor and restart this assistant." } }) + "\n");
    }
  }
}
