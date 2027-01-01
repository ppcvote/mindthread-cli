import { existsSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { apiUrl, configFile, deleteConfig, isPrintableKey, readConfig, resolveKey, writeConfig, type Config } from "./client.js";
import { clients, planClient, selectClients, type Client } from "./clients.js";
import { LoginError, openBrowser, revoke, signIn, keyPage } from "./device.js";
import { ownerOnly } from "./files.js";
import { McpError, McpSession, mcpUrl } from "./mcp.js";
import { emit, EXIT, line, printJson, state, UsageError } from "./output.js";

const prompts = [
  "Draft a Threads post in my voice about what I learned this week. Show me before posting.",
  "Find a good time this week for that draft and schedule it after I confirm.",
  "Review last week's Threads results and suggest one idea to try next.",
];
type Options = { yes?: boolean; clients?: string; dryRun?: boolean; browser: boolean; login?: boolean; keyStdin?: boolean };

async function choose(all: Client[], opts: Options, interactive: boolean) {
  const found = all.filter(c => c.detected);
  if (opts.clients !== undefined) return selectClients(all, opts.clients);
  if (opts.yes || opts.dryRun || !found.length) return found;
  if (!interactive) throw new UsageError("Use --yes --clients cursor,codex or --clients none for CLI only.");
  found.forEach((c, i) => line(`  [x] ${i + 1}. ${c.name}`));
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = (await rl.question("Keep which assistants? Enter numbers (1,3), none, or press Enter for all: ")).trim();
    if (!answer) return found;
    return selectClients(found, answer.split(",").map(v => found[Number(v) - 1]?.id ?? v).join(","));
  } finally { rl.close(); }
}

async function accountSummary(key: string, requestLink = false) {
  const session = new McpSession(key);
  const me = await session.call("get_me");
  const clean = (value: string) => value.split(key).join("[redacted]").replace(/[\x00-\x1F\x7F]/g, "");
  if (typeof me.plan !== "string" || !me.plan) throw new McpError();
  const accounts = Array.isArray(me.accounts) ? me.accounts :
    me.accounts?.connected === 0 ? [] : (await session.call("list_accounts")).accounts;
  if (!Array.isArray(accounts)) throw new McpError();
  const handles: string[] = [];
  for (const a of accounts) {
    if (!a || a.connected === false || ["disconnected", "revoked", "inactive"].includes(a.status)) continue;
    const handle = typeof a === "string" ? a : a.threads_username ?? a.username ?? a.handle ?? a.display_name;
    if (typeof handle === "string" && handle) handles.push("@" + clean(handle).replace(/^@/, ""));
  }
  let connect_url: string | undefined;
  if (!handles.length) {
    connect_url = "https://mindthread.tw";
    try {
      const link = requestLink ? await session.call("connect_account_link") : {};
      const raw = link.connect_url ?? link.url ?? link.oauth_url ?? link.auth_url;
      if (typeof raw === "string" && !raw.includes(key)) {
        const url = new URL(raw);
        if (url.protocol === "https:" && !url.username && !url.password) connect_url = url.href;
      }
    } catch { /* Users can still connect from the dashboard if link creation needs approval. */ }
  }
  return { plan: clean(me.plan), accounts: handles, connect_url };
}

function showAccount(summary: Awaited<ReturnType<typeof accountSummary>>) {
  line(`Plan: ${summary.plan}`);
  line(summary.accounts.length ? "Connected: " + summary.accounts.join(", ") : "Connect a Threads account at " + summary.connect_url);
}

export async function init(opts: Options, promptHidden: (q: string) => Promise<string>, readStdin: () => Promise<string>) {
  readConfig(true);
  const interactive = !!process.stdin.isTTY && !opts.yes && !state.json && !process.env.CI;
  const all = clients();
  const detected = all.filter(c => c.detected).map(c => c.id);
  const existing = resolveKey();
  if (opts.login && existing.source === "env") throw new UsageError("Unset MINDTHREAD_API_KEY before using --login.");
  if (opts.clients !== undefined) selectClients(all, opts.clients);
  if (!interactive && detected.length && !opts.yes && !opts.clients && !opts.dryRun) throw new UsageError("Use --yes --clients cursor,codex or --clients none for CLI only.");
  const progress = (url: string, code?: string, complete?: string) => {
    process.stderr.write(state.json ? JSON.stringify({ verification_uri: url, user_code: code }) + "\n"
      : code ? `Open ${url} and enter ${code} to approve sign-in.\n` : `Open ${url} and create an API key.\n`);
    if (interactive && opts.browser) openBrowser(complete || url);
  };
  let login: Config | undefined;
  if (!opts.dryRun && (!existing.key || opts.login)) {
    login = await signIn(progress, async () => {
      if (opts.keyStdin) return readStdin();
      if (interactive) return promptHidden("Paste the API key (hidden): ");
      throw new LoginError("key_required", "Device sign-in is unavailable. Set MINDTHREAD_API_KEY or pipe a key with --key-stdin.");
    });
  }
  const selected = await choose(all, opts, interactive);
  const plans = selected.map(planClient);
  const changes = plans.map(p => p.info);
  const credential = login?.credentialType ?? existing.source;
  const preview = { detected, clients: changes, config: configFile(), credential };
  const showFiles = () => {
    line("Detected: " + (detected.join(", ") || "none"));
    for (const file of changes) line(`${file.action} ${file.path}${file.backup ? " (backup: " + file.backup + ")" : ""}`);
    if (!changes.length) line("CLI only. Use --clients to add an assistant.");
  };
  if (opts.dryRun) {
    emit({ ok: true, dry_run: true, ...preview, sign_in: !existing.key || !!opts.login }, () => {
      line(!existing.key || opts.login ? `Would sign in and save to ${configFile()}` : `Would use credential from ${credential}`);
      showFiles();
    });
    return;
  }
  const key = login?.apiKey ?? existing.key!;
  await new McpSession().call("list_formulas");
  const summary = await accountSummary(key, true);
  if (login) writeConfig({ ...login, apiUrl: apiUrl(), mcpUrl: mcpUrl() });
  for (const plan of plans) plan.apply();
  emit({ ok: true, ...preview, ...summary, checks: ["list_formulas", "get_me"], prompts }, () => {
    showFiles();
    if (credential === "env") line("Assistants must inherit MINDTHREAD_API_KEY. No key was saved.");
    line("Passed: list_formulas (no key), get_me");
    showAccount(summary);
    if (changes.length) line("Restart your assistants.");
    prompts.forEach(p => line(p));
  });
}

export async function doctor() {
  const checks: { name: string; ok: boolean; message: string }[] = [];
  const check = (name: string, ok: boolean, message: string) => checks.push({ name, ok, message });
  const { key, source } = resolveKey();
  const file = configFile();
  try {
    readConfig(true);
    if (existsSync(file)) {
      const secure = ownerOnly(file);
      check("config", secure, secure ? file : `Restrict ${file} to your user or run mindthread init --login.`);
    } else check("config", source === "env", source === "env" ? "Using the environment." : `Missing ${file}. Run mindthread init.`);
  } catch {
    check("config", false, `Fix the JSON and permissions in ${file}, then run mindthread init.`);
  }
  const valid = !!key && isPrintableKey(key);
  check("credential", valid, valid ? `Using ${source}.` : "Set MINDTHREAD_API_KEY or run mindthread init.");
  for (const c of clients().filter(c => c.detected)) {
    try {
      const { action } = planClient(c).info;
      check(c.id, true, action === "unchanged" ? c.path : `Optional: run mindthread init --clients ${c.id} to connect.`);
    } catch {
      check(c.id, false, `Fix ${c.path} and run mindthread init --clients ${c.id}.`);
    }
  }
  try {
    await new McpSession().call("list_formulas");
    check("list_formulas", true, "Connected without a key.");
  } catch { check("list_formulas", false, "Check the network and MINDTHREAD_MCP_URL, then retry."); }
  let summary: Awaited<ReturnType<typeof accountSummary>> | undefined;
  if (valid) {
    try {
      summary = await accountSummary(key);
      check("get_me", true, "Signed in.");
    } catch {
      check("get_me", false, source === "env" ? "Check MINDTHREAD_API_KEY and its permissions." : "Check permissions in Settings or run mindthread init --login.");
    }
  }
  const ok = checks.every(c => c.ok);
  emit({ ok, checks, ...summary }, () => {
    for (const c of checks) line(`${c.ok ? "OK" : "Check"} ${c.name}: ${c.message}`);
    if (summary) showAccount(summary);
  });
  if (!ok) process.exitCode = EXIT.error;
}

export async function logout() {
  const config = readConfig(true);
  const env = !!process.env.MINDTHREAD_API_KEY?.trim();
  let revoked = false;
  if (config.apiKey) {
    try { await revoke(config); revoked = true; } catch { /* Still remove the local credential. */ }
    const { apiKey, credentialType, clientId, revokeUrl, ...rest } = config;
    if (Object.keys(rest).length) writeConfig({ apiKey: undefined, credentialType: undefined, clientId: undefined, revokeUrl: undefined });
    else deleteConfig();
  }
  const ok = !config.apiKey || revoked;
  const next = !ok ? `Revocation not confirmed. Disable this connection in ${keyPage}.` : undefined;
  emit({ ok, removed: !!config.apiKey, revoked, environment_key: env, next }, () => {
    line(revoked ? "Revoked and removed the saved credential." : config.apiKey ? "Removed the saved credential." : "No saved credential.");
    if (next) line(next);
    if (env) line("MINDTHREAD_API_KEY is still set. Unset it separately.");
  });
  if (!ok) process.exitCode = EXIT.error;
}

export function setupFailure(e: unknown) {
  if (!(e instanceof LoginError || e instanceof McpError)) return false;
  const code = e instanceof LoginError ? e.code : "mcp_error";
  if (state.json) printJson({ error: { code, message: e.message } });
  else process.stderr.write(e.message + "\n");
  process.exitCode = e instanceof McpError && e.status !== 401 ? EXIT.error : EXIT.auth;
  return true;
}
