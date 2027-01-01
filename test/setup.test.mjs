import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import childProcess from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, statSync } from "node:fs";
import { clients, launcher, planClient } from "../dist/clients.js";
import { configFile } from "../dist/client.js";

const token = "mock-session-only", pasted = "mt_test_" + "fixture_only", device = "private-device";
let home, base, server, calls, mode, savedEnv, seq = 0;
beforeEach(async t => {
  home = mkdtempSync(join(process.cwd(), ".setup-test-"));
  calls = [];
  mode = "ok";
  savedEnv = { ...process.env };
  for (const name of Object.keys(process.env)) if (name.startsWith("MINDTHREAD_")) delete process.env[name];
  Object.assign(process.env, {
    HOME: home, USERPROFILE: home, APPDATA: join(home, "Roaming"), XDG_CONFIG_HOME: join(home, ".config"),
    CODEX_HOME: join(home, ".codex"), MINDTHREAD_CONFIG_DIR: join(home, ".mindthread"),
  });
  assert.equal(homedir(), home);
  if (process.platform === "win32" && process.env.TEST_NO_SPAWN === "1") {
    t.mock.method(childProcess, "execFileSync", (exe, args, options) => {
      assert.equal(exe, "powershell.exe");
      assert.ok(options.env.MT_ACL_FILE.startsWith(home));
      assert.ok(!args.join(" ").includes(token));
      if (args.at(-1).includes("CreateNew")) writeFileSync(options.env.MT_ACL_FILE, "", { flag: "wx" });
    });
  }
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const c of req) raw += c;
    const form = Object.fromEntries(new URLSearchParams(raw));
    const send = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (req.url === "/oauth/device/code") {
      calls.push(["device", form.client_id]);
      if (mode === "fallback") return send(404, {});
      if (mode === "disabled") return send(403, { error: { code: "feature_disabled" } });
      return send(200, { user_code: "TEST-1234", verification_uri: base + "/verify", device_code: device,
        expires_in: mode === "timeout" ? 0.05 : 60, interval: mode === "timeout" ? 1 : 0.01 });
    }
    if (req.url === "/oauth/token") {
      calls.push(["token", form.device_code === device, form.grant_type]);
      if (mode === "denied") return send(400, { error: "access_denied", error_description: device });
      if (calls.length === 2) return send(400, { error: "authorization_pending" });
      return send(200, { access_token: token, token_type: "Bearer" });
    }
    if (req.url === "/oauth/revoke") {
      calls.push(["revoke", form.token === token]);
      return send(mode === "offline" ? 503 : 200, {});
    }
    if (req.url !== "/api/mcp") return send(404, {});
    const { id, method, params } = JSON.parse(raw);
    if (method === "initialize") {
      res.setHeader("Mcp-Session-Id", "test-session");
      return send(200, { jsonrpc: "2.0", id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } });
    }
    if (method === "notifications/initialized") return send(202, {});
    const name = params.name;
    const key = ["fallback", "disabled"].includes(mode) ? pasted : token;
    calls.push([name, req.headers.authorization === (name === "list_formulas" ? undefined : "Bearer " + key),
      req.headers["mcp-session-id"] === "test-session"]);
    if (mode === "bad" && name === "get_me") return send(401, { error: token });
    const data = name === "get_me" ? { plan: "demo", accounts: { connected: mode === "empty" ? 0 : 1 }, key }
      : name === "connect_account_link" ? { url: "https://mindthread.tw/connect/demo" } : name === "list_accounts" ? { accounts: [{ threads_username: "demo" }] } : { ok: true };
    const result = { structuredContent: { ok: true, data } };
    if (name === "get_me") {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      return res.end("event: message\ndata: " + JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n\n");
    }
    send(200, { jsonrpc: "2.0", id, result });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  base = "http://127.0.0.1:" + server.address().port;
  process.env.MINDTHREAD_API_URL = base + "/api/v1";
});
afterEach(async () => {
  if (server) await new Promise(r => { server.close(r); server.closeAllConnections(); });
  for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k];
  Object.assign(process.env, savedEnv);
  rmSync(home, { recursive: true, force: true });
});

async function cli(...args) {
  const { argv, exitCode } = process;
  const out = process.stdout.write, err = process.stderr.write;
  let stdout = "", stderr = "", code;
  try {
    process.argv = [process.execPath, "mindthread", ...args];
    process.exitCode = 0;
    process.stdout.write = chunk => { stdout += chunk; return true; };
    process.stderr.write = chunk => { stderr += chunk; return true; };
    await import("../dist/index.js?test=" + (++seq));
    code = process.exitCode;
  } finally {
    process.argv = argv;
    process.exitCode = exitCode;
    process.stdout.write = out;
    process.stderr.write = err;
  }
  for (const secret of [device, token, pasted]) assert.ok(!(stdout + stderr).includes(secret), "no secret output");
  return { code, stdout, stderr };
}

const init = (...args) => cli("init", "--yes", "--clients", "cursor", "--no-browser", ...args);
test("device approval, tool checks, doctor and revoke", async () => {
  const r = await init();
  assert.equal(r.code, 0, r.stderr);
  if (process.env.SHOW_SETUP === "1") console.log(r.stderr + r.stdout);
  assert.match(r.stderr, /verify.*TEST-1234/);
  assert.match(r.stdout, /Plan: demo\nConnected: @demo/);
  assert.deepEqual(calls.map(c => c[0]), ["device", "token", "token", "list_formulas", "get_me", "list_accounts"]);
  assert.deepEqual(calls[1].slice(1), [true, "urn:ietf:params:oauth:grant-type:device_code"]);
  for (const call of calls.slice(3)) assert.deepEqual(call.slice(1), [true, true]);
  assert.ok(JSON.parse(readFileSync(configFile())).apiKey === token);
  if (process.platform !== "win32") assert.equal(statSync(configFile()).mode & 0o777, 0o600);
  const check = await cli("doctor", "--json");
  assert.equal(check.code, 0, check.stdout);
  assert.equal(JSON.parse(check.stdout).plan, "demo");
  const logout = await cli("logout", "--json");
  assert.equal(JSON.parse(logout.stdout).revoked, true);
  assert.deepEqual(calls.at(-1), ["revoke", true]);
  assert.ok(!JSON.parse(readFileSync(configFile())).apiKey);
});
for (const [scenario, code] of [["denied", "access_denied"], ["timeout", "expired_token"], ["bad", "mcp_error"]]) {
  test(scenario + " never prompts for a fallback or writes credentials", async () => {
    mode = scenario;
    const r = await init("--json");
    assert.equal(r.code, 4, r.stderr + r.stdout);
    assert.equal(JSON.parse(r.stdout).error.code, code);
    assert.equal(JSON.parse(r.stderr).user_code, "TEST-1234");
    assert.equal(existsSync(configFile()), false);
    assert.equal(existsSync(join(home, ".cursor")), false);
  });
}
for (const scenario of ["fallback", "disabled"]) test(scenario + " accepts one pasted key", async () => {
  mode = scenario;
  const { init } = await import("../dist/setup.js");
  const { state } = await import("../dist/output.js");
  let questions = 0, output = "";
  const out = process.stdout.write, err = process.stderr.write;
  const interactive = scenario === "fallback";
  const originalTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  const originalJson = state.json;
  state.json = !interactive;
  try {
    delete process.env.CI;
    Object.defineProperty(process.stdin, "isTTY", { value: interactive, configurable: true });
    process.stdout.write = process.stderr.write = s => { output += s; return true; };
    await init({ yes: !interactive, clients: "cursor", browser: false, keyStdin: !interactive },
      async prompt => {
        assert.ok(interactive);
        assert.match(prompt, /hidden/);
        questions++;
        return pasted;
      }, async () => {
        assert.ok(!interactive);
        questions++;
        return pasted;
      });
  } finally {
    process.stdout.write = out;
    process.stderr.write = err;
    state.json = originalJson;
    if (originalTTY) Object.defineProperty(process.stdin, "isTTY", originalTTY);
    else delete process.stdin.isTTY;
  }
  assert.equal(questions, 1);
  assert.ok(!output.includes(pasted));
  assert.match(output, /mindthread.tw\/settings/);
  assert.ok(JSON.parse(readFileSync(configFile())).apiKey === pasted);
  const r = await cli("logout", "--json");
  assert.equal(r.code, 0);
  assert.deepEqual(calls.at(-1), ["disable_this_key", true, true]);
});
test("no accounts, JSON output, remote revocation failure", async () => {
  mode = "empty";
  const r = await init("--json");
  const result = JSON.parse(r.stdout);
  assert.equal(result.prompts.length, 3);
  assert.equal(result.connect_url, "https://mindthread.tw/connect/demo");
  assert.deepEqual(result.accounts, []);
  mode = "offline";
  const end = await cli("logout", "--json");
  assert.equal(end.code, 1);
  assert.match(JSON.parse(end.stdout).next, /Disable/);
  assert.ok(!JSON.parse(readFileSync(configFile())).apiKey);
});
test("dry run stays offline, no files", async () => {
  const r = await init("--dry-run", "--json");
  assert.equal(JSON.parse(r.stdout).clients[0].action, "create");
  assert.deepEqual(calls, []);
  assert.ok(!existsSync(configFile()) && !existsSync(join(home, ".cursor")));
});
for (const id of ["claude-code", "claude-desktop", "cursor", "vscode", "codex", "gemini", "cline", "windsurf"]) {
  test("merge, backup and repeat: " + id, () => {
    const client = clients().find(c => c.id === id);
    const { path } = client;
    assert.ok(path.startsWith(home));
    mkdirSync(dirname(path), { recursive: true });
    const group = id === "vscode" ? "servers" : "mcpServers";
    const before = id === "codex" ? 'model = "demo"\n[mcp_servers.other]\ncommand = "keep"\n'
      : '{' + (id === "vscode" ? "// comment\n" : "") + '"unrelated": 123456789123456789, "' + group + '": {"other":{"command":"keep"}}}';
    writeFileSync(path, before);
    assert.ok(clients().find(c => c.id === id).detected);
    const plan = planClient(client);
    plan.apply();
    assert.equal(readFileSync(plan.info.backup, "utf8"), before);
    const after = readFileSync(path, "utf8");
    assert.match(after, /mindthread-cli/);
    assert.match(after, /keep/);
    assert.ok(!after.includes(token) && !after.includes("MINDTHREAD_API_KEY"));
    if (id === "codex") assert.ok(after.startsWith(before));
    else {
      assert.match(after, /123456789123456789/);
      const config = JSON.parse(after.replace("// comment", ""));
      assert.equal(config[group].other.command, "keep");
      assert.ok(config[group].mindthread.args.includes("mcp"));
      if (id === "vscode") assert.equal(config.servers.mindthread.type, "stdio");
    }
    assert.equal(planClient(client).info.action, "unchanged");
  });
}
test("Windows profile and roaming paths can include spaces and Unicode", () => {
  const paths = Object.fromEntries(clients("C:\\Users\\Test 人", "win32", { APPDATA: "D:\\Roam Here" }, () => false).map(c => [c.id, c.path]));
  assert.equal(paths["claude-desktop"], "D:\\Roam Here\\Claude\\claude_desktop_config.json");
  assert.equal(paths.vscode, "D:\\Roam Here\\Code\\User\\mcp.json");
  assert.equal(paths.codex, "C:\\Users\\Test 人\\.codex\\config.toml");
  assert.equal(paths.cline, "D:\\Roam Here\\Code\\User\\globalStorage\\saoudrizwan.claude-dev\\settings\\cline_mcp_settings.json");
  assert.deepEqual(launcher("win32").args, ["/d", "/c", "npx", "-y", "mindthread-cli", "mcp"]);
});

test("assistant stdio bridge forwards tool calls with the saved key and hides echoes", async () => {
  const { Readable, PassThrough } = await import("node:stream");
  const { serveMcp } = await import("../dist/mcp.js");
  assert.equal((await init("--json")).code, 0);
  const input = [
    { id: 1, method: "initialize", params: {} },
    { method: "notifications/initialized" },
    { id: 2, method: "tools/call", params: { name: "get_me", arguments: {} } },
  ].map(m => JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n");
  let response = "";
  const out = new PassThrough();
  out.on("data", chunk => { response += chunk; });
  await serveMcp(Readable.from(input), out);
  assert.ok(!response.includes(token));
  const messages = response.trim().split("\n").map(l => JSON.parse(l));
  assert.deepEqual(messages.map(m => m.id), [1, 2]);
  assert.equal(messages[1].result.structuredContent.data.plan, "demo");
  assert.deepEqual(calls.at(-1), ["get_me", true, true]);
});

test("invalid config is preserved and doctor suggests a fix", async () => {
  mkdirSync(dirname(configFile()), { recursive: true });
  writeFileSync(configFile(), "{bad");
  const d = await cli("doctor", "--json");
  assert.equal(d.code, 1);
  assert.match(JSON.parse(d.stdout).checks[0].message, /Fix the JSON/);
  assert.equal((await init("--json")).code, 1);
  assert.equal(readFileSync(configFile(), "utf8"), "{bad");
});

test("JSONC and old MindThread settings can be upgraded without changing other entries", () => {
  const client = clients().find(c => c.id === "vscode");
  mkdirSync(dirname(client.path), { recursive: true });
  const before = '{"servers":{/*keep*/ "mindthread":{"args":["old"]},"other":{"command":"keep"},}, "inputs":[],}';
  writeFileSync(client.path, before);
  planClient(client).apply();
  const text = readFileSync(client.path, "utf8");
  assert.ok(text.includes("/*keep*/") && text.includes('"other":{"command":"keep"}'));
  assert.ok(text.includes("mindthread-cli") && !text.includes("old"));
  assert.equal(planClient(client).info.action, "unchanged");
});

test("environment credentials stay in the environment", async () => {
  process.env.MINDTHREAD_API_KEY = token;
  const result = await init("--json");
  assert.equal(JSON.parse(result.stdout).credential, "env");
  assert.equal(existsSync(configFile()), false);
  assert.equal(JSON.parse((await cli("logout", "--json")).stdout).environment_key, true);
  assert.deepEqual(calls.map(c => c[0]), ["list_formulas", "get_me", "list_accounts"]);
});
