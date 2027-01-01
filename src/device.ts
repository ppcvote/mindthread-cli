import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { apiUrl, checkApiUrl, isPrintableKey, type Config } from "./client.js";
import { McpSession } from "./mcp.js";

export const keyPage = "https://mindthread.tw/settings";
export const clientId = () => process.env.MINDTHREAD_CLIENT_ID || "mindthread-cli";
function endpoint(kind: "DEVICE" | "TOKEN" | "REVOKE", path: string) {
  const base = process.env.MINDTHREAD_OAUTH_URL || checkApiUrl(apiUrl()).origin + "/oauth";
  return process.env[`MINDTHREAD_${kind}_URL`] || base.replace(/\/+$/, "") + "/" + path;
}
export const revokeUrl = () => endpoint("REVOKE", "revoke");

export function openBrowser(url: string) {
  const [command, ...args] = process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler", url]
    : [process.platform === "darwin" ? "open" : "xdg-open", url];
  // The URL and code are always displayed, even if no browser is available.
  const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

export class LoginError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}
const expired = () => new LoginError("expired_token", "The code expired. Run mindthread init for a new code.");

async function form(url: string, fields: Record<string, string>, deadline = Infinity) {
  const target = checkApiUrl(url, "OAuth endpoint");
  const remaining = Math.min(deadline - Date.now(), Number(process.env.MINDTHREAD_TIMEOUT_MS) || 20000);
  if (remaining <= 0) throw expired();
  try {
    const response = await fetch(target, { method: "POST", headers: { Accept: "application/json" },
      body: new URLSearchParams(fields), redirect: "error", signal: AbortSignal.timeout(Math.ceil(remaining)) });
    const raw = await response.text();
    let body;
    try { body = raw ? JSON.parse(raw) : {}; } catch { body = { error: "invalid_response" }; }
    return { status: response.status, ok: response.ok, body, error: body?.error?.code ?? body?.error ?? body?.code };
  } catch {
    if (Date.now() >= deadline) throw expired();
    throw new LoginError("network_error", "Cannot reach MindThread. Check your network and OAuth URLs, then run mindthread init.");
  }
}

type Progress = (url: string, code?: string, complete?: string) => void;

export async function signIn(progress: Progress, paste: () => Promise<string>): Promise<Config> {
  const client_id = clientId();
  const start = await form(endpoint("DEVICE", "device/code"), { client_id });
  const grant = start.body;
  if ([404, 501].includes(start.status) || grant?.enabled === false ||
      ["feature_disabled", "device_flow_disabled", "device_authorization_disabled", "disabled", "unsupported_grant_type"].includes(start.error)) {
    progress(keyPage);
    const apiKey = (await paste()).trim();
    if (!/^mt_(live|test)_[A-Za-z0-9_-]{8,}$/.test(apiKey)) {
      throw new LoginError("invalid_key", "Copy a MindThread API key from Settings, then run mindthread init.");
    }
    return { apiKey, credentialType: "key", revokeUrl: undefined, clientId: undefined };
  }
  if (!start.ok || !grant || typeof grant.device_code !== "string" || !grant.device_code ||
      typeof grant.user_code !== "string" || !isPrintableKey(grant.user_code) ||
      typeof grant.verification_uri !== "string" || !Number.isFinite(grant.expires_in)) {
    throw new LoginError("invalid_response", "Cannot start sign-in. Check MINDTHREAD_DEVICE_URL and try again.");
  }
  const deadline = Date.now() + grant.expires_in * 1000;
  const safeLink = (raw: string) => {
    const link = checkApiUrl(raw, "verification link");
    if (link.href.includes(grant.device_code)) throw new LoginError("invalid_response", "Invalid verification link. Contact MindThread support.");
    return link.href;
  };
  progress(safeLink(grant.verification_uri), grant.user_code,
    grant.verification_uri_complete ? safeLink(grant.verification_uri_complete) : undefined);
  let interval = grant.interval > 0 && Number.isFinite(grant.interval) ? grant.interval * 1000 : 5000;
  for (;;) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw expired();
    await sleep(Math.min(remaining, interval, 2147483647));
    if (remaining <= interval || Date.now() >= deadline) throw expired();
    const token = await form(endpoint("TOKEN", "token"), {
      client_id, device_code: grant.device_code, grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }, deadline);
    if (Date.now() >= deadline) throw expired();
    if (token.error === "authorization_pending") continue;
    if (token.error === "slow_down") { interval += 5000; continue; }
    if (token.error === "access_denied") throw new LoginError("access_denied", "Sign-in declined. Run mindthread init when you are ready.");
    if (token.error === "expired_token") throw expired();
    if (!token.ok || token.error || typeof token.body?.access_token !== "string" || !isPrintableKey(token.body.access_token) ||
        (token.body.token_type && String(token.body.token_type).toLowerCase() !== "bearer")) {
      throw new LoginError("invalid_response", "Cannot finish sign-in. Check MINDTHREAD_TOKEN_URL and run mindthread init.");
    }
    return { apiKey: token.body.access_token, credentialType: "device", revokeUrl: revokeUrl(), clientId: client_id };
  }
}

export async function revoke(config: Config): Promise<void> {
  if (config.credentialType === "device") {
    const result = await form(config.revokeUrl || revokeUrl(), {
      token: config.apiKey!, token_type_hint: "access_token", client_id: config.clientId || clientId(),
    });
    if (!result.ok || result.error || result.body?.ok === false) throw Error();
  } else {
    await new McpSession(config.apiKey, config.mcpUrl).call("disable_this_key");
  }
}
