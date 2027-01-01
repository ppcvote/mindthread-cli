// Contract tests with a local mock of https://mindthread.tw/api/v1: each command must send the
// documented method, path and body, only use routes listed in src/routes.ts, render errors with
// the documented exit codes, and never print the full key.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { matchRoute } from "../dist/routes.js";
import { checkApiUrl, isLoopbackHost, isOfficialHost, isPrintableKey, mask, redactUrl, sameTrust, scrubKey } from "../dist/client.js";

const BIN = fileURLToPath(new URL("../dist/index.js", import.meta.url));
const KEY = "mt_test_FAKEKEY000000000000000wxyz";
const ACC1 = "AAAAAAAAAAAAAAAAAAA1"; // 20-char Firestore-style ids
const ACC2 = "BBBBBBBBBBBBBBBBBBB2";

const ok = (data, extra = {}) => ({ status: 200, body: { ok: true, request_id: "req_test", data, ...extra } });
const fail = (status, error) => ({ status, body: { error: { request_id: "req_err", ...error } } });

/** Default answers per route; a test can override with its own handler */
function answer(req) {
  const p = req.path;
  if (p === "/accounts") return ok({ accounts: [
    { id: ACC1, threads_username: "@brand_one", display_name: "Brand One", status: "active", stats: { followers: 10, total_posts: 3 } },
    { id: ACC2, threads_username: "@brand_two", display_name: "Brand Two", status: "active", stats: { followers: 20, total_posts: 5 } },
  ] });
  if (p === "/me") return ok({ plan: "pro", key: { id: "K1", label: "agent", prefix: "mt_test", last4: "wxyz", kind: "test", scopes: { read: "allow" } }, api: { remaining_today: 499, daily_limit: 500, reset_at: "2026-10-27T16:00:00.000Z" }, accounts: { total: 2, connected: 2 } });
  if (p === "/content/publish") return ok({ post: { id: "post1", kind: "text", status: req.body.publish_now ? "published" : "scheduled", publish_at: req.body.publish_at ?? null } });
  if (p === "/content/schedule") return ok({ id: "sch1", status: "scheduled", publish_at: "2026-10-27T01:00:00.000Z" });
  if (p === "/content/generate") return ok({ contents: [{ text: "draft one", formula_used: "curiosity_hook", char_count: 9, rule_violations: [] }] });
  if (p === "/schedules") return ok({ schedules: [{ id: "s1", status: "scheduled", publish_at: "2026-10-27T01:00:00.000Z", text: "hello" }] });
  if (p === "/library" && req.method === "POST") return ok({ added: req.body.items.length, ids: req.body.items.map((_, i) => `lib${i}`), items: [] });
  if (p === "/patrol/cloud/pending") return ok({ items: [{ id: "pend1", type: "reply", draft: "nice point", post: { text: "original post", permalink: "https://www.threads.net/@x/post/1" } }], has_more: false, next_cursor: null });
  return ok({ echo: true });
}

async function mock(override) {
  const calls = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const u = new URL(req.url, "http://x");
      const path = u.pathname.replace(/^\/api\/v1/, "");
      const call = { method: req.method, path, query: Object.fromEntries(u.searchParams), headers: req.headers, body: raw ? JSON.parse(raw) : undefined };
      calls.push(call);
      const out = (override && override(call)) || answer(call);
      res.writeHead(out.status, { "Content-Type": "application/json", ...(out.headers || {}) });
      res.end(JSON.stringify(out.body));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${server.address().port}/api/v1`, calls, close: () => new Promise((r) => server.close(r)) };
}

function cli(args, env = {}, input) {
  return new Promise((resolve) => {
    const home = mkdtempSync(join(tmpdir(), "mt-cli-"));
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { ...process.env, MINDTHREAD_CONFIG_DIR: join(home, ".mindthread"), MINDTHREAD_API_KEY: KEY, MINDTHREAD_ACCOUNT: "", MINDTHREAD_JSON: "", ...env },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr, home }));
    if (input !== undefined) child.stdin.end(input); else child.stdin.end();
  });
}

/** Run a command against a fresh mock and return { r, calls } */
async function withMock(args, { env = {}, override, input } = {}) {
  const m = await mock(override);
  try {
    const r = await cli(args, { MINDTHREAD_API_URL: m.url, ...env }, input);
    for (const c of m.calls) assert.ok(matchRoute(c.method, c.path), `${c.method} ${c.path} is listed in src/routes.ts`);
    for (const c of m.calls) {
      assert.equal(c.headers.authorization, `Bearer ${KEY}`);
      assert.match(c.headers["user-agent"], /^mindthread-cli\/\d+\.\d+\.\d+/);
    }
    assert.ok(!r.stdout.includes(KEY) && !r.stderr.includes(KEY), "the full key is never printed");
    return { r, calls: m.calls };
  } finally { await m.close(); }
}

test("whoami renders the plan; --json prints the envelope untouched", async () => {
  const { r } = await withMock(["whoami"]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /Plan\s+pro/);
  assert.match(r.stdout, /499\/500/);
  const j = await withMock(["whoami", "--json"]);
  assert.equal(JSON.parse(j.r.stdout).data.plan, "pro");
  const env = await withMock(["whoami"], { env: { MINDTHREAD_JSON: "1" } });
  assert.equal(JSON.parse(env.r.stdout).request_id, "req_test");
});

test("post --now publishes to the account picked by @handle", async () => {
  const { r, calls } = await withMock(["post", "hello world", "-a", "@brand_two", "--now", "--topic-tag", "Threads 新手"]);
  assert.equal(r.code, 0, r.stderr);
  const pub = calls.find((c) => c.path === "/content/publish");
  assert.deepEqual(pub.body, { account_id: ACC2, text: "hello world", publish_now: true, topic_tag: "Threads 新手" });
  assert.match(r.stdout, /Published/);
});

test("post --at sends publish_at; relative times become ISO; offsets are required", async () => {
  const { calls } = await withMock(["post", "later", "-a", ACC1, "--at", "2026-11-01T09:00:00+08:00", "--media", "https://x.test/a.png,https://x.test/b.png"]);
  const pub = calls.find((c) => c.path === "/content/publish");
  assert.equal(pub.body.publish_at, "2026-11-01T09:00:00+08:00");
  assert.deepEqual(pub.body.media_urls, ["https://x.test/a.png", "https://x.test/b.png"]);
  assert.equal(calls.some((c) => c.path === "/accounts"), false, "a 20-char id skips the account lookup");

  const rel = await withMock(["post", "soon", "-a", ACC1, "--at", "+2h"]);
  const at = Date.parse(rel.calls.find((c) => c.path === "/content/publish").body.publish_at);
  assert.ok(Math.abs(at - (Date.now() + 2 * 3600e3)) < 120e3);

  const bad = await withMock(["post", "x", "-a", ACC1, "--at", "2026-11-01 09:00"]);
  assert.equal(bad.r.code, 2);
  assert.match(bad.r.stderr, /UTC offset/);
  assert.equal(bad.calls.length, 0);
});

test("warnings from the API are printed one per line and never change the exit code (API 1.17.0)", async () => {
  const warn = { code: "off_hours", message: "Scheduled for 03:00 (Asia/Taipei), outside this account's usual posting hours (9:00, 21:00, based on its posting times). Make sure this time is intended.", message_zh: "x", detail: {} };
  const { r } = await withMock(["post", "later", "-a", ACC1, "--at", "2026-11-01T03:00:00+08:00"], { override: (c) => c.path === "/content/publish" ? ok({ post: { id: "p9", kind: "text", status: "scheduled", publish_at: c.body.publish_at }, warnings: [warn] }) : null });
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /⚠ off_hours: Scheduled for 03:00/);
  const q = await withMock(["queue", "list", "-a", ACC1], { override: (c) => c.path === "/library" && c.method === "GET" ? ok({ items: [{ id: "lib1", position: 1, next_publish_at: "2026-10-29T01:30:00.000Z", text: "昨天的新聞", warnings: [{ code: "stale_time_reference", message: "Written 10/26, publishing 10/29 (3 days later)", message_zh: "x", detail: {} }] }] }) : null });
  assert.match(q.r.stdout, /⚠ lib1: stale_time_reference: Written 10\/26/);
  const j = await withMock(["post", "later", "-a", ACC1, "--at", "2026-11-01T03:00:00+08:00", "--json"], { override: (c) => c.path === "/content/publish" ? ok({ post: { id: "p9" }, warnings: [warn] }) : null });
  assert.equal(JSON.parse(j.r.stdout).data.warnings[0].code, "off_hours", "--json keeps the envelope untouched");
});

test("changed_since_last_viewed prints the removed and added sentences on approve, bulk approve, edit and schedules list (API 1.18.0)", async () => {
  const changed = { code: "changed_since_last_viewed", message: "Changed since the account owner last viewed it (10/25 14:02, Asia/Taipei): 1 sentence removed, 1 added. Review the difference before it goes out.", message_zh: "x", detail: { removed: ["Seats are limited."], added: ["Seats are gone, join the next batch."], removed_count: 1, added_count: 1, media_changed: true, time_changed: false } };
  const a = await withMock(["queue", "approve", "lib1"], { override: (c) => c.path === "/library/lib1/approve" ? ok({ id: "lib1", status: "queued", warnings: [changed] }) : null });
  assert.equal(a.r.code, 0, a.r.stderr);
  assert.match(a.r.stdout, /⚠ lib1: changed_since_last_viewed: Changed since the account owner last viewed it/);
  assert.match(a.r.stdout, /\n      - Seats are limited\./);
  assert.match(a.r.stdout, /\n      \+ Seats are gone, join the next batch\./);
  assert.match(a.r.stdout, /~ media changed/);
  const b = await withMock(["queue", "approve", "lib1", "lib2"], { override: (c) => c.path === "/library/bulk" ? ok({ action: "approve", requested: 2, done: 2, results: [{ id: "lib1", ok: true, status: "queued", warnings: [changed] }, { id: "lib2", ok: true, status: "queued", warnings: [] }] }) : null });
  assert.match(b.r.stdout, /⚠ lib1: changed_since_last_viewed/);
  assert.doesNotMatch(b.r.stdout, /lib2: changed/);
  const e = await withMock(["queue", "edit", "lib1", "new text"], { override: (c) => c.path === "/library/lib1" && c.method === "PATCH" ? ok({ id: "lib1", status: "queued", warnings: [changed] }) : null });
  assert.match(e.r.stdout, /✓ Updated lib1[\s\S]*⚠ lib1: changed_since_last_viewed/);
  const l = await withMock(["schedules", "list"], { override: (c) => c.path === "/schedules" ? ok({ schedules: [{ id: "p1", status: "scheduled", publish_at: "2026-10-30T01:00:00.000Z", text: "hello", warnings: [{ ...changed, detail: { ...changed.detail, media_changed: false, time_changed: true, previous_scheduled_at: "2026-10-29T01:00:00.000Z", scheduled_at: "2026-10-30T01:00:00.000Z" } }] }] }) : null });
  assert.match(l.r.stdout, /⚠ p1: changed_since_last_viewed/);
  assert.match(l.r.stdout, /~ publish time: 2026-10-29T01:00:00.000Z → 2026-10-30T01:00:00.000Z/);
  const j = await withMock(["queue", "approve", "lib1", "--json"], { override: (c) => c.path === "/library/lib1/approve" ? ok({ id: "lib1", status: "queued", warnings: [changed] }) : null });
  assert.equal(JSON.parse(j.r.stdout).data.warnings[0].code, "changed_since_last_viewed", "--json keeps the envelope untouched");
  assert.equal(j.r.code, 0);
});

test("post --best-time uses /content/schedule with auto_optimize_time; text can come from stdin", async () => {
  const { r, calls } = await withMock(["post", "-", "-a", ACC1, "--best-time"], { input: "from stdin\n" });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(calls.at(-1).body, { account_id: ACC1, text: "from stdin", auto_optimize_time: true });
});

test("post needs exactly one timing flag and an account when several are connected", async () => {
  const none = await withMock(["post", "x", "-a", ACC1]);
  assert.equal(none.r.code, 2);
  const many = await withMock(["post", "x", "--now"]);
  assert.equal(many.r.code, 2);
  assert.match(many.r.stderr, /@brand_one, @brand_two/);
  const env = await withMock(["post", "x", "--now"], { env: { MINDTHREAD_ACCOUNT: "brand_one" } });
  assert.equal(env.calls.at(-1).body.account_id, ACC1);
});

test("approval_required exits 3 and hands over the confirmation link", async () => {
  const { r } = await withMock(["post", "x", "-a", ACC1, "--now"], {
    override: (c) => c.path === "/content/publish" && fail(403, { code: "approval_required", message: "Needs owner", approval_id: "apr_1", approval: { id: "apr_1", human_url: "https://mindthread.tw/approve/apr_1", human_message: "Your agent wants to publish a post" } }),
  });
  assert.equal(r.code, 3);
  assert.match(r.stderr, /https:\/\/mindthread\.tw\/approve\/apr_1/);
  assert.match(r.stderr, /mindthread approval apr_1/);
  assert.match(r.stderr, /request_id req_err/);
});

test("errors: insufficient_scope shows the fix, rate limits exit 5, rejected keys exit 4, --json prints the error envelope", async () => {
  const scope = await withMock(["schedules"], { override: () => fail(403, { code: "insufficient_scope", message: "Denied", required: ["read"], fix: "Settings → API keys → Edit permissions" }) });
  assert.equal(scope.r.code, 1);
  assert.match(scope.r.stderr, /Fix: Settings → API keys/);

  const rl = await withMock(["schedules"], { override: () => fail(429, { code: "rate_limit_exceeded", message: "Too many", window: "minute", limit: 120, used: 120, retry_after_seconds: 30 }) });
  assert.equal(rl.r.code, 5);
  assert.match(rl.r.stderr, /Retry after 30 s/);

  const bad = await withMock(["whoami"], { override: () => fail(401, { code: "unauthorized", message: "Invalid API token" }) });
  assert.equal(bad.r.code, 4);
  assert.match(bad.r.stderr, /rejected MINDTHREAD_API_KEY/);

  const rules = await withMock(["--json", "post", "x", "-a", ACC1, "--now"], { override: (c) => c.path === "/content/publish" && fail(422, { code: "content_rules_violated", message: "Blocked", violations: [{ rule: "forbid_cta" }] }) });
  assert.equal(rules.r.code, 1);
  assert.equal(JSON.parse(rules.r.stdout).error.code, "content_rules_violated");
});

test("no key: exits 4 before any request", async () => {
  const { r, calls } = await withMock(["accounts"], { env: { MINDTHREAD_API_KEY: "" } });
  assert.equal(r.code, 4);
  assert.match(r.stderr, /No API key/);
  assert.equal(calls.length, 0);
});

test("generate, schedules, queue add (--- separated stdin), patrol pending/approve/reject, keyword suggestions", async () => {
  const g = await withMock(["generate", "remote work", "-n", "2", "-f", "curiosity_hook"]);
  assert.deepEqual(g.calls[0].body, { topic: "remote work", count: 2, formula: "curiosity_hook" });
  assert.match(g.r.stdout, /draft one/);

  const s = await withMock(["schedules", "-a", ACC1]);
  assert.deepEqual(s.calls[0].query, { account_id: ACC1 });
  assert.match(s.r.stdout, /s1/);

  const q = await withMock(["queue", "add", "-", "-a", ACC1, "--draft"], { input: "first\n---\nsecond\n" });
  assert.deepEqual(q.calls[0].body, { account_id: ACC1, status: "draft", items: [{ text: "first" }, { text: "second" }] });

  const p = await withMock(["patrol", "pending", "-a", ACC1]);
  assert.deepEqual(p.calls[0].query, { account_id: ACC1, status: "pending" });
  assert.match(p.r.stdout, /nice point/);

  const ap = await withMock(["patrol", "approve", "pend1", "--reply", "edited"]);
  assert.equal(ap.calls[0].path, "/patrol/cloud/pending/pend1/approve");
  assert.deepEqual(ap.calls[0].body, { reply: "edited" });

  const rj = await withMock(["patrol", "reject", "pend1"]);
  assert.equal(rj.calls[0].path, "/patrol/cloud/pending/pend1/reject");

  const kw = await withMock(["patrol", "keywords", "-a", ACC1]);
  assert.equal(kw.calls[0].path, "/patrol/cloud/keyword-suggestions");

  const ps = await withMock(["patrol", "set", "-a", ACC1, "--keywords", "保險,#退休", "--daily-cap", "10", "--review", "--disable"]);
  assert.deepEqual(ps.calls[0].body, { account_id: ACC1, keywords: ["保險", "#退休"], daily_cap: 10, enabled: false, review_before_reply: true });
});

test("patrol approve: one id single route, several ids or --all batch route, flagged drafts reported", async () => {
  const batchAnswer = (c) => c.path === "/patrol/cloud/pending/approve" ? ok({ approved: [{ id: "p1", account_id: ACC1, reply_id: "r1" }, { id: "p2", account_id: ACC1, reply_id: "r2" }], failed: [], skipped: [{ id: "p3", account_id: ACC1, reason: "needs_individual", flags: ["political"] }], remaining: 0, cap_left: { [ACC1]: 3 } }) : null;
  const many = await withMock(["patrol", "approve", "p1", "p2", "p3"], { override: batchAnswer });
  assert.equal(many.r.code, 0);
  assert.equal(many.calls[0].path, "/patrol/cloud/pending/approve");
  assert.deepEqual(many.calls[0].body, { ids: ["p1", "p2", "p3"] });
  assert.match(many.r.stdout, /Sent 2 replies/);
  assert.match(many.r.stdout, /p3\s+needs_individual \(political\)/);

  const all = await withMock(["patrol", "approve", "--all", "-a", ACC1], { override: batchAnswer });
  assert.deepEqual(all.calls[0].body, { account_id: ACC1, all: true });

  const one = await withMock(["patrol", "approve", "p1"]);
  assert.equal(one.calls[0].path, "/patrol/cloud/pending/p1/approve");

  for (const bad of [["patrol", "approve"], ["patrol", "approve", "p1", "--all", "-a", ACC1], ["patrol", "approve", "p1", "p2", "--reply", "x"], ["patrol", "approve", ...Array.from({ length: 51 }, (_, i) => `p${i}`)]]) {
    const r = await withMock(bad);
    assert.equal(r.r.code, 2, bad.join(" "));
    assert.equal(r.calls.length, 0);
  }
});

test("queue approve uses the single route for one id and bulk for several", async () => {
  const one = await withMock(["queue", "approve", "lib1"]);
  assert.equal(one.calls[0].path, "/library/lib1/approve");
  const many = await withMock(["queue", "approve", "lib1", "lib2"]);
  assert.deepEqual(many.calls[0].body, { action: "approve", ids: ["lib1", "lib2"] });
});

test("insights accepts -a all; settings set sends only changed fields", async () => {
  const i = await withMock(["insights", "-a", "all", "-p", "30d"]);
  assert.deepEqual(i.calls[0].query, { account_id: "all", period: "30d" });
  const st = await withMock(["settings", "set", "-a", ACC1, "--schedule-times", "09:00,21:00", "--review-before-publish", "true", "--content-rules", "{\"forbid_cta\":true,\"enforce\":\"block\"}", "--dry-run"]);
  assert.equal(st.calls[0].method, "PATCH");
  assert.equal(st.calls[0].path, `/accounts/${ACC1}/settings`);
  assert.deepEqual(st.calls[0].body, { schedule_times: "09:00,21:00", review_before_publish: true, content_rules: { forbid_cta: true, enforce: "block" }, dry_run: true });
});

test("ids from the command line cannot change the route", async () => {
  const { calls } = await withMock(["schedules", "cancel", "../me"]);
  assert.equal(calls[0].path, "/schedules/..%2Fme");
});

test("raw api command passes method, path, query and body", async () => {
  const m = await mock();
  try {
    const r = await cli(["api", "POST", "/api/v1/accounts/x/material", "-d", "{\"dry\":true}", "-q", "a=1"], { MINDTHREAD_API_URL: m.url });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(m.calls[0].path, "/accounts/x/material");
    assert.deepEqual(m.calls[0].query, { a: "1" });
    assert.deepEqual(m.calls[0].body, { dry: true });
    assert.equal(JSON.parse(r.stdout).ok, true);
  } finally { await m.close(); }
});

test("auth login verifies and saves the key with owner-only permissions; status masks it; logout removes it", async () => {
  const m = await mock();
  try {
    const login = await cli(["auth", "login", KEY], { MINDTHREAD_API_URL: m.url, MINDTHREAD_API_KEY: "" });
    assert.equal(login.code, 0, login.stderr);
    assert.equal(m.calls[0].path, "/me");
    const file = join(login.home, ".mindthread", "config.json");
    assert.equal(JSON.parse(readFileSync(file, "utf8")).apiKey, KEY);
    assert.ok(!login.stdout.includes(KEY));
    if (process.platform !== "win32") assert.equal((await import("node:fs")).statSync(file).mode & 0o777, 0o600);

    const bad = await cli(["auth", "login", "not-a-key", "--no-verify"], { MINDTHREAD_API_KEY: "" });
    assert.equal(bad.code, 2);
  } finally { await m.close(); }

  const home = mkdtempSync(join(tmpdir(), "mt-cli-"));
  const dir = join(home, ".mindthread");
  const run = (args) => new Promise((resolve) => {
    const c = spawn(process.execPath, [BIN, ...args], { env: { ...process.env, MINDTHREAD_CONFIG_DIR: dir, MINDTHREAD_API_KEY: "" } });
    let out = "";
    c.stdout.on("data", (d) => (out += d));
    c.on("close", (code) => resolve({ code, out }));
    c.stdin.end();
  });
  (await import("node:fs")).mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ apiKey: KEY }));
  const st = await run(["auth", "status"]);
  assert.match(st.out, /mt_test_…wxyz/);
  assert.ok(!st.out.includes(KEY));
  const out = await run(["auth", "logout"]);
  assert.equal(out.code, 0);
  assert.equal(existsSync(join(dir, "config.json")), false);
  const none = await run(["auth", "status"]);
  assert.equal(none.code, 4);
});

test("help and version exit 0; unknown commands exit 2", async () => {
  assert.equal((await cli(["--help"])).code, 0);
  const v = await cli(["--version"]);
  assert.match(v.stdout.trim(), /^\d+\.\d+\.\d+$/);
  assert.equal((await cli(["nope"])).code, 2);
});

test("events --follow ends with one JSON line on a terminal error", async () => {
  const { r } = await withMock(["events", "--follow", "--json"], {
    override: () => fail(401, { code: "unauthorized", message: "Invalid key" }),
  });
  assert.equal(r.code, 4);
  assert.equal(r.stdout.trim().split("\n").length, 1);
  assert.equal(JSON.parse(r.stdout).error.code, "unauthorized");
});

test("help includes a command example for each group and subcommand", async () => {
  const commands = [""];
  for (const command of commands) {
    const args = command ? command.split(" ") : [];
    const r = await cli([...args, "--help"]);
    assert.equal(r.code, 0);
    assert.match(r.stdout, /\nExample.*\n  (?:MINDTHREAD_API_KEY=mt_test_your_key )?mindthread .+/);
    const list = r.stdout.split("Commands:\n")[1]?.split("\n\n")[0] ?? "";
    for (const [, name] of list.matchAll(/^  ([a-z-]+) /gm)) {
      if (name !== "help") commands.push([...args, name].join(" "));
    }
  }
});

test("post preview works offline and matches the real request before account resolution", async () => {
  const args = ["post", "Hello", "-a", "@brand_one", "--at", "2027-03-01T09:00:00+08:00"];
  const { r, calls } = await withMock([...args, "--dry-run", "--json"], { env: { MINDTHREAD_API_KEY: "" } });
  assert.equal(r.code, 0);
  assert.equal(calls.length, 0);
  const { ok, dry_run, persisted, data } = JSON.parse(r.stdout);
  assert.deepEqual({ ok, dry_run, persisted }, { ok: true, dry_run: true, persisted: false });
  assert.equal(data.account, "@brand_one");
  const bad = await withMock(["post", "Hello", "--now", "--topic-tag", "--dry-run"]);
  assert.equal(bad.r.code, 2);
  assert.equal(bad.calls.length, 0);
  const sent = (await withMock(args)).calls.at(-1);
  assert.equal(data.path, sent.path);
  assert.deepEqual({ account_id: ACC1, ...data.body }, sent.body);
});

test("JSON includes actionable errors even before the command runs", async () => {
  for (const args of [
    ["--json", "nope"], ["--json", "auth"], ["post", "--at", "--json", "--dry-run"],
    ["--json", "post", "x", "--dry-run"], ["--json", "post", "x", "--dry-run", "--at", "2027-02-31T09:00:00+08:00"],
  ]) {
    const r = await cli(args);
    assert.equal(r.code, 2);
    const { error } = JSON.parse(r.stdout);
    assert.equal(error.code, "usage_error");
    assert.match(error.fix, /--help/);
  }
  const missing = await cli(["whoami", "--json"], { MINDTHREAD_API_KEY: "" });
  assert.equal(missing.code, 4);
  assert.match(JSON.parse(missing.stdout).error.message, /MINDTHREAD_API_KEY/);
});

test("post --dry-run ends with the next step: where to get a test key, and whether the key in use is live", async () => {
  const args = ["post", "Hello", "--at", "+2h", "--dry-run"];
  const [none, trial, live] = await Promise.all(["", KEY, KEY.replace("mt_test_", "mt_live_")].map((k) => withMock(args, { env: { MINDTHREAD_API_KEY: k } })));
  assert.match(none.r.stdout, /Next: create a test key at https:\/\/mindthread\.tw\/login\?next=\/settings\/developers, .* without --dry-run/);
  assert.match(trial.r.stdout, /Next: .* Your test key only simulates it\./);
  assert.match(live.r.stdout, /Next: your key is live\./);
  for (const x of [none, trial, live]) assert.equal(x.calls.length, 0);
});

// ── Polling that fits the daily quota (0.4.1, 2026-11-02): free keys have 50 calls a day and every poll counts ──
import { suggestedPollSeconds, rateLimitPause, taipeiTime } from "../dist/polling.js";

/** Run a never-ending command (events --follow) and stop it `ms` after its first line on stderr, so a slow machine cannot end the run before the first poll */
async function followFor(args, override, ms) {
  const m = await mock(override);
  try {
    const home = mkdtempSync(join(tmpdir(), "mt-cli-"));
    const child = spawn(process.execPath, [BIN, ...args], {
      env: { ...process.env, MINDTHREAD_CONFIG_DIR: join(home, ".mindthread"), MINDTHREAD_API_KEY: KEY, MINDTHREAD_ACCOUNT: "", MINDTHREAD_JSON: "", MINDTHREAD_API_URL: m.url },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.stdin.end();
    for (const giveUp = Date.now() + 60_000; !stderr && child.exitCode === null && Date.now() < giveUp;) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, ms));
    child.kill();
    await new Promise((r) => child.on("close", r));
    return { stdout, stderr, calls: m.calls };
  } finally { await m.close(); }
}

test("suggested poll interval follows the daily quota (same tiers as the server)", () => {
  assert.equal(suggestedPollSeconds(50), 1800);
  assert.equal(suggestedPollSeconds(200), 900);
  assert.equal(suggestedPollSeconds(500), 300);
  assert.equal(suggestedPollSeconds(1000), 120);
  assert.equal(suggestedPollSeconds(5000), 60);
  assert.equal(suggestedPollSeconds(null), 1800, "unknown quota: assume the free plan");
  for (const limit of [50, 100, 200, 500, 1000, 5000]) assert.ok(Math.ceil(86400 / suggestedPollSeconds(limit)) <= limit, `${limit}/day is enough for one polled endpoint`);
});

test("a daily 429 pauses until reset_at; other windows wait retry_after_seconds", () => {
  const now = Date.parse("2026-11-02T03:00:00Z");
  const reset = "2026-11-02T16:00:00Z"; // 00:00 Asia/Taipei
  const p = rateLimitPause({ window: "daily", limit: 50, used: 50, reset_at: reset, retry_after_seconds: 46800, suggested_poll_interval_seconds: 1800 }, now);
  assert.equal(p.daily, true);
  assert.equal(p.seconds, 46805, "13 h until reset plus a few seconds");
  assert.match(p.message, /Daily API limit reached \(50\/50 calls today\)\. Pausing until 2026-11-03 00:00 Asia\/Taipei \(in 13h 0m\)/);
  assert.match(p.message, /poll every 30m or slower, or use webhooks/);
  const stale = rateLimitPause({ window: "daily", limit: 50, reset_at: reset, retry_after_seconds: 50000 }, now);
  assert.equal(stale.seconds, 50005, "never shorter than Retry-After");
  const minute = rateLimitPause({ window: "minute", retry_after_seconds: 12 }, now);
  assert.deepEqual([minute.daily, minute.seconds], [false, 12]);
  assert.equal(taipeiTime(Date.parse(reset)), "2026-11-03 00:00 Asia/Taipei");
});

test("events --follow: default interval comes from X-RateLimit-Limit and says so; one call, not one a minute", async () => {
  const { stderr, calls } = await followFor(["events", "--follow"], (c) => c.path === "/events" && ({ status: 200, headers: { "X-RateLimit-Limit": "50", "X-RateLimit-Remaining": "49" }, body: { ok: true, data: { events: [], latest_at: null } } }), 2500);
  assert.equal(calls.filter((c) => c.path === "/events").length, 1);
  assert.match(stderr, /Polling every 30m \(48 calls\/day; this key's daily quota is 50\)\./);
});

test("events --follow: --interval faster than the quota warns once", async () => {
  const { stderr } = await followFor(["events", "--follow", "--interval", "60"], (c) => c.path === "/events" && ({ status: 200, headers: { "X-RateLimit-Limit": "50" }, body: { ok: true, data: { events: [] } } }), 2500);
  assert.match(stderr, /Polling every 1m \(1440 calls\/day; this key's daily quota is 50\)\. That is more than the quota/);
});

test("events --follow: a daily 429 stops polling until reset_at instead of retrying", async () => {
  const reset = new Date(Date.now() + 60_000).toISOString();
  const { stderr, calls } = await followFor(["events", "--follow", "--interval", "10"], (c) => c.path === "/events" && fail(429, { code: "rate_limit_exceeded", message: "Daily API limit reached.", window: "daily", limit: 50, used: 50, reset_at: reset, retry_after_seconds: 60, suggested_poll_interval_seconds: 1800 }), 12_000);
  assert.equal(calls.filter((c) => c.path === "/events").length, 1, "no second call before reset_at, even with --interval 10");
  assert.match(stderr, /Daily API limit reached \(50\/50 calls today\)\. Pausing until .* Asia\/Taipei \(in 1m\)/);
});

test("a daily 429 outside --follow says when it resets and to stop until then (exit 5)", async () => {
  const { r } = await withMock(["schedules"], { override: () => fail(429, { code: "rate_limit_exceeded", message: "Daily API limit reached.", window: "daily", limit: 50, used: 50, reset_at: "2026-11-02T16:00:00.000Z", retry_after_seconds: 3600, suggested_poll_interval_seconds: 1800 }) });
  assert.equal(r.code, 5);
  assert.match(r.stderr, /Daily API limit reached \(50\/50\)\. It resets at 00:00 Asia\/Taipei \(2026-11-02T16:00:00\.000Z\), in 3600 s; every call before then fails, so stop until then\. Each call counts, polls included: poll every 30 min or slower\./);
});

test("patrol pending reads the API shape: post is the text, author, permalink and posted_at beside it", async () => {
  const item = { id: "p9", type: "discovered", keyword: "漲粉", post_author: "someone", post: "the original post text", permalink: "https://www.threads.com/@someone/post/ABC", posted_at: "2026-10-18T09:00:00.000Z", draft: null, reply: null };
  const { r } = await withMock(["patrol", "pending", "-a", ACC1], { override: (c) => c.path === "/patrol/cloud/pending" && ok({ items: [item], has_more: false, next_cursor: null }) });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /post: {2}the original post text/);
  assert.match(r.stdout, /by: {4}@someone {2}2026-10-18T09:00:00\.000Z/);
  assert.match(r.stdout, /link: {2}https:\/\/www\.threads\.com\/@someone\/post\/ABC/);
});

test("approval prints the Threads permalink of an executed publish", async () => {
  const { r } = await withMock(["approval", "apr_9"], { override: (c) => c.path === "/approvals/apr_9" && ok({ approval: { id: "apr_9", status: "executed", decision: "once", result: { ok: true, permalink: "https://www.threads.com/@brand_one/post/DdvNFFzjhZt" } } }) });
  assert.equal(r.code, 0);
  assert.match(r.stdout, /link: {2}https:\/\/www\.threads\.com\/@brand_one\/post\/DdvNFFzjhZt/);
});

// --- Where the key may go: https anywhere, plain http only to loopback, no cross-host redirects ---

/** A bare server that records every request; listens dual-stack on :: unless a host is given */
async function rawServer(handler, host = "::") {
  const calls = [];
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const call = { method: req.method, url: req.url, headers: req.headers, body: raw };
      calls.push(call);
      const out = handler(call, server.address().port) || { status: 200, body: { ok: true, data: { plan: "pro" } } };
      res.writeHead(out.status, { "Content-Type": "application/json", ...(out.headers || {}) });
      res.end(out.body === undefined ? "" : JSON.stringify(out.body));
    });
  });
  await new Promise((r) => server.listen(0, host, r));
  return { port: server.address().port, calls, close: () => new Promise((r) => server.close(r)) };
}

test("host rules: mindthread.tw and its subdomains are official; only localhost, 127.0.0.1 and ::1 are loopback", () => {
  for (const h of ["mindthread.tw", "api.mindthread.tw", "WWW.MindThread.tw"]) assert.ok(isOfficialHost(h), h);
  for (const h of ["notmindthread.tw", "mindthread.tw.example.com", "mindthread.tw.", "example.com"]) assert.ok(!isOfficialHost(h), h);
  for (const h of ["localhost", "127.0.0.1", "[::1]"]) assert.ok(isLoopbackHost(h), h);
  for (const h of ["127.0.0.2", "[::ffff:7f00:1]", "0.0.0.0", "localhost.example.com", "10.0.0.1", "foo.localhost", "notlocalhost", "evil.localhost"]) assert.ok(!isLoopbackHost(h), h);
  assert.throws(() => checkApiUrl("http://foo.localhost/api/v1"), (e) => e.code === "insecure_api_url");
  assert.equal(checkApiUrl("https://example.com/api/v1").host, "example.com");
  assert.equal(checkApiUrl("http://[::1]:8080/api/v1").hostname, "[::1]");
  assert.throws(() => checkApiUrl("http://example.com/api/v1"), (e) => e.code === "insecure_api_url" && /Nothing was sent/.test(e.message));
  assert.throws(() => checkApiUrl("http://mindthread.tw/api/v1"), (e) => e.code === "insecure_api_url");
  assert.throws(() => checkApiUrl("ftp://example.com/"), (e) => e.code === "insecure_api_url");
  assert.throws(() => checkApiUrl("not a url"), (e) => e.code === "invalid_api_url");
});

test("plain http to a host that is not loopback is refused before any connection, so the key is never sent", async () => {
  // [::ffff:7f00:1] reaches this machine but is not on the loopback allowlist: an old build connects and sends the key
  const s = await rawServer(() => null);
  try {
    for (const args of [["whoami", "--json"], ["auth", "login", KEY, "--json"]]) {
      const r = await cli(args, { MINDTHREAD_API_URL: `http://[::ffff:7f00:1]:${s.port}/api/v1` });
      assert.equal(r.code, 2, r.stderr);
      const err = JSON.parse(r.stdout).error;
      assert.equal(err.code, "insecure_api_url");
      assert.match(err.message, /Refusing to connect to http:\/\/\[::ffff:7f00:1\]:\d+ \(from MINDTHREAD_API_URL\)/);
      assert.ok(!existsSync(join(r.home, ".mindthread", "config.json")), "auth login saved nothing");
    }
    const human = await cli(["whoami"], { MINDTHREAD_API_URL: `http://[::ffff:7f00:1]:${s.port}/api/v1` });
    assert.equal(human.code, 2);
    assert.match(human.stderr, /^Error: Refusing to connect .* Use an https:\/\/ URL; plain http is only allowed for localhost, 127\.0\.0\.1 and ::1\. Nothing was sent\.\n$/);
    assert.equal(s.calls.length, 0, "no request reached the server");
  } finally { await s.close(); }

  // the same rule for apiUrl in config.json (.invalid never resolves, so nothing can leave even on an old build)
  const dir = mkdtempSync(join(tmpdir(), "mt-cli-cfg-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ apiUrl: "http://example.invalid/api/v1" }));
  const r = await cli(["whoami", "--json"], { MINDTHREAD_CONFIG_DIR: dir, MINDTHREAD_API_URL: "" });
  assert.equal(r.code, 2, r.stderr);
  assert.equal(JSON.parse(r.stdout).error.code, "insecure_api_url");
  assert.match(JSON.parse(r.stdout).error.message, /from apiUrl in .*config\.json/);
});

test("plain http to localhost, 127.0.0.1 and ::1 works for local development, with a note naming the host", async () => {
  const s = await rawServer(() => null);
  try {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      const r = await cli(["whoami", "--json"], { MINDTHREAD_API_URL: `http://${host}:${s.port}/api/v1` });
      assert.equal(r.code, 0, r.stderr);
      assert.equal(JSON.parse(r.stdout).data.plan, "pro");
      assert.match(r.stderr, new RegExp(`^Note: the API key will be sent to ${host.replace(/[[\]]/g, "\\$&")}:${s.port} \\(set by MINDTHREAD_API_URL\\), not mindthread\\.tw\\.\\n$`));
    }
    assert.equal(s.calls.length, 3);
    for (const c of s.calls) assert.equal(c.headers.authorization, `Bearer ${KEY}`);
  } finally { await s.close(); }
});

test("a custom https host gets one stderr note before the key is sent; requests without the key get none", async () => {
  // .invalid never resolves: the note must be printed before the connection is tried
  const r = await cli(["whoami", "--json"], { MINDTHREAD_API_URL: "https://example.invalid/api/v1" });
  assert.equal(r.code, 1);
  assert.equal(JSON.parse(r.stdout).error.code, "network_error");
  assert.equal(r.stderr, "Note: the API key will be sent to example.invalid (set by MINDTHREAD_API_URL), not mindthread.tw.\n");
  const noKey = await cli(["api", "GET", "/formulas", "--no-auth", "--json"], { MINDTHREAD_API_URL: "https://example.invalid/api/v1" });
  assert.equal(noKey.code, 1);
  assert.equal(noKey.stderr, "", "api --no-auth sends no key, so no note");
});

test("a redirect to another host is not followed, so the key does not travel with it", async () => {
  const other = await rawServer(() => null);
  const first = await rawServer((c) => ({ status: 307, headers: { Location: `http://localhost:${other.port}/api/v1/me` } }), "127.0.0.1");
  try {
    const r = await cli(["whoami", "--json"], { MINDTHREAD_API_URL: `http://127.0.0.1:${first.port}/api/v1` });
    assert.equal(r.code, 1, r.stderr);
    const err = JSON.parse(r.stdout).error;
    assert.equal(err.code, "cross_host_redirect");
    assert.match(err.message, new RegExp(`127\\.0\\.0\\.1:${first.port} redirected to http://localhost:${other.port}\\. The CLI does not follow redirects to another host, so the API key was not sent there`));
    assert.equal(first.calls.length, 1);
    assert.equal(other.calls.length, 0, "the other host got no request at all");
  } finally { await first.close(); await other.close(); }
});

test("a same-host redirect is followed with the key; 303 after a POST becomes a GET without a body; loops stop", async () => {
  const s = await rawServer((c) => {
    if (c.url === "/api/v1/me") return { status: 308, headers: { Location: "/api/v1/me-moved" } };
    if (c.url === "/api/v1/content/publish") return { status: 303, headers: { Location: "/api/v1/result" } };
    if (c.url === "/api/v1/loop") return { status: 302, headers: { Location: "/api/v1/loop" } };
    return null;
  }, "127.0.0.1");
  try {
    const me = await cli(["whoami", "--json"], { MINDTHREAD_API_URL: `http://127.0.0.1:${s.port}/api/v1` });
    assert.equal(me.code, 0, me.stderr);
    assert.deepEqual(s.calls.map((c) => [c.method, c.url, c.headers.authorization]), [["GET", "/api/v1/me", `Bearer ${KEY}`], ["GET", "/api/v1/me-moved", `Bearer ${KEY}`]]);
    s.calls.length = 0;

    const post = await cli(["api", "POST", "/content/publish", "-d", '{"text":"hi"}', "--json"], { MINDTHREAD_API_URL: `http://127.0.0.1:${s.port}/api/v1` });
    assert.equal(post.code, 0, post.stderr);
    assert.deepEqual(s.calls.map((c) => [c.method, c.url, c.body, c.headers["content-type"]]), [["POST", "/api/v1/content/publish", '{"text":"hi"}', "application/json"], ["GET", "/api/v1/result", "", undefined]]);
    s.calls.length = 0;

    const loop = await cli(["api", "GET", "/loop", "--json"], { MINDTHREAD_API_URL: `http://127.0.0.1:${s.port}/api/v1` });
    assert.equal(loop.code, 1);
    assert.equal(JSON.parse(loop.stdout).error.code, "too_many_redirects");
    assert.equal(s.calls.length, 6);
  } finally { await s.close(); }
});

// ── review follow-ups, round 2 (2026-12-19) ──
test("the key stays only within one origin or between https mindthread.tw hosts: an https to http step, a look-alike host or a plain-http official host are all refused", () => {
  const u = (s) => new URL(s);
  // allowed
  assert.equal(sameTrust(u("https://mindthread.tw/api/v1/me"), u("https://mindthread.tw/api/v1/me2")), true);
  assert.equal(sameTrust(u("https://mindthread.tw/api/v1/me"), u("https://api.mindthread.tw/x")), true);
  assert.equal(sameTrust(u("https://api.mindthread.tw/x"), u("https://mindthread.tw/y")), true);
  assert.equal(sameTrust(u("http://127.0.0.1:8080/a"), u("http://127.0.0.1:8080/b")), true);
  // official https to official http: refused (the key would travel unencrypted)
  assert.equal(sameTrust(u("https://mindthread.tw/api/v1/me"), u("http://mindthread.tw/api/v1/me")), false);
  assert.equal(sameTrust(u("https://mindthread.tw/api/v1/me"), u("http://api.mindthread.tw/api/v1/me")), false);
  assert.equal(sameTrust(u("http://mindthread.tw/a"), u("https://mindthread.tw/b")), false, "from plain http is a different origin");
  // other hosts and ports
  assert.equal(sameTrust(u("https://mindthread.tw/a"), u("https://notmindthread.tw/a")), false);
  assert.equal(sameTrust(u("https://mindthread.tw/a"), u("https://mindthread.tw.evil.example/a")), false);
  assert.equal(sameTrust(u("http://127.0.0.1:8080/a"), u("http://127.0.0.1:9090/a")), false);
  assert.equal(sameTrust(u("http://127.0.0.1:8080/a"), u("http://localhost:8080/a")), false);
});

test("redactUrl rebuilds a parsed URL: credentials become ***@, query and fragment are dropped, an unparseable string is not shown", () => {
  assert.equal(redactUrl("https://user:PWSECRET@mindthread.tw/api/v1"), "https://***@mindthread.tw/api/v1");
  assert.equal(redactUrl("https://onlyuser@mindthread.tw/api/v1"), "https://***@mindthread.tw/api/v1");
  assert.equal(redactUrl("https://mindthread.tw/api/v1/@me"), "https://mindthread.tw/api/v1/@me");
  assert.equal(redactUrl("https://mindthread.tw/api/v1?token=QSECRET#FRAGSECRET"), "https://mindthread.tw/api/v1");
  // every spelling that carries a password, none of which the old text match caught
  const spellings = {
    "@ in the password": "https://user:PW@SECRET@mindthread.tw/api/v1",
    "space": "https://user:PW SECRET@mindthread.tw/api/v1",
    "tab": "https://user:PW\tSECRET@mindthread.tw/api/v1",
    "backslashes": "https:\\\\user:PWSECRET@mindthread.tw/api/v1",
    "one slash": "https:/user:PWSECRET@mindthread.tw/api/v1",
    "no slash": "https:user:PWSECRET@mindthread.tw/api/v1",
  };
  for (const [name, raw] of Object.entries(spellings)) {
    const shown = redactUrl(raw);
    assert.ok(!/SECRET|user/.test(shown), `${name}: ${shown}`);
    assert.match(shown, /^https:\/\/\*\*\*@mindthread\.tw\/api\/v1$/, name);
  }
  // not a URL (a password with a slash breaks parsing): nothing of it is shown
  assert.equal(redactUrl("https://user:PW/SECRET@"), "(invalid URL)");
  assert.equal(redactUrl("no url here"), "(invalid URL)");
});

test("an API URL with credentials is refused before any connection, in every spelling", async () => {
  const spellings = [
    "https://user:PW@SECRET@mindthread.invalid/api/v1", "https://user:PW SECRET@mindthread.invalid/api/v1", "https://user:PW\tSECRET@mindthread.invalid/api/v1",
    "https:\\\\user:PWSECRET@mindthread.invalid/api/v1", "https:/user:PWSECRET@mindthread.invalid/api/v1", "https:user:PWSECRET@mindthread.invalid/api/v1",
    "https://user:PW/SECRET@mindthread.invalid/api/v1",
  ];
  for (const raw of spellings) {
    assert.throws(() => checkApiUrl(raw), (e) => ["invalid_api_url"].includes(e.code) && !/SECRET|PW/.test(e.message), raw);
    for (const args of [["whoami"], ["whoami", "--json"], ["auth", "status"], ["auth", "status", "--json"], ["api", "GET", "/me", "--json"]]) {
      const r = await cli(args, { MINDTHREAD_API_URL: raw });
      const all = r.stdout + r.stderr;
      assert.ok(!/SECRET|PW|user:/.test(all), `${JSON.stringify(raw)} ${args.join(" ")}: ${all}`);
      if (args[0] !== "auth") assert.equal(r.code, 2, `${JSON.stringify(raw)} ${args.join(" ")}: ${all}`);
    }
  }
});

test("an API key with a line break or other control character is refused before any request, and no part of it is printed", async () => {
  const s = await rawServer(() => null);
  try {
    const bad = { "line break": "mt_live_FRONTPART0000\nSECRETBACKPART9999", "carriage return": "mt_live_FRONTPART0000\rSECRETBACKPART9999", "tab": "mt_live_FRONTPART0000\tSECRETBACKPART9999", "inner space": "mt_live_FRONTPART0000 SECRETBACKPART9999", "control": "mt_live_FRONTPART0000\x01SECRETBACKPART9999" };
    for (const [name, key] of Object.entries(bad)) {
      // MINDTHREAD_API_KEY is trimmed but not cleaned inside; the default URL is used too (no connection must be tried)
      for (const url of [`http://127.0.0.1:${s.port}/api/v1`, ""]) {
        for (const args of [["whoami"], ["whoami", "--json"], ["api", "GET", "/me", "--json"], ["auth", "status"], ["auth", "status", "--json"]]) {
          const r = await cli(args, { MINDTHREAD_API_KEY: key, MINDTHREAD_API_URL: url });
          const all = r.stdout + r.stderr;
          assert.ok(!/FRONTPART|SECRETBACKPART/.test(all), `${name} ${args.join(" ")}: ${all}`);
          if (args[0] === "whoami" || args[0] === "api") {
            assert.equal(r.code, 4, `${name} ${args.join(" ")}: ${all}`);
            assert.match(all, /not a valid key/);
            assert.match(all, /MINDTHREAD_API_KEY/);
          }
        }
      }
    }
    assert.equal(s.calls.length, 0, "no request reached the server");
    // the same through the saved config file
    const dir = mkdtempSync(join(tmpdir(), "mt-cli-badkey-"));
    writeFileSync(join(dir, "config.json"), JSON.stringify({ apiKey: bad["line break"] }));
    const r = await cli(["whoami", "--json"], { MINDTHREAD_CONFIG_DIR: dir, MINDTHREAD_API_KEY: "", MINDTHREAD_API_URL: `http://127.0.0.1:${s.port}/api/v1` });
    assert.equal(r.code, 4);
    assert.ok(!/FRONTPART|SECRETBACKPART/.test(r.stdout + r.stderr), r.stdout + r.stderr);
    assert.match(JSON.parse(r.stdout).error.message, /apiKey in .*config\.json/);
    // a request that sends no key is not blocked by a bad key
    const noAuth = await cli(["api", "GET", "/formulas", "--no-auth", "--json"], { MINDTHREAD_API_KEY: bad["line break"], MINDTHREAD_API_URL: `http://127.0.0.1:${s.port}/api/v1` });
    assert.equal(noAuth.code, 0, noAuth.stdout + noAuth.stderr);
    assert.equal(s.calls.length, 1);
    assert.equal(s.calls[0].headers.authorization, undefined);
  } finally { await s.close(); }
});

test("mask and scrubKey never reveal more than the fixed prefix and the last 4 characters", () => {
  assert.equal(mask(KEY), "mt_test_…wxyz");
  assert.equal(mask("short"), "…");
  assert.equal(mask("garbage_FRONTPART0000"), "…0000", "a key without a known prefix shows only its last 4");
  assert.equal(mask("mt_live_FRONT\nBACKPART"), "… (22 characters)");
  assert.ok(isPrintableKey(KEY));
  for (const k of ["a b", "a\nb", "a\tb", "a\x00b", "a…b", ""]) assert.ok(!isPrintableKey(k), JSON.stringify(k));
  assert.equal(scrubKey(`bad header "${KEY}" here`, KEY), `bad header "mt_test_…wxyz" here`);
  assert.equal(scrubKey("no key here", KEY), "no key here");
  assert.equal(scrubKey("anything", undefined), "anything");
});

test("a server error that repeats the key is shown with the key masked, in text and --json", async () => {
  const m = await mock(() => ({ status: 401, body: { error: { code: "unauthorized", message: `bad key ${KEY}` } } }));
  try {
    for (const args of [["whoami"], ["whoami", "--json"]]) {
      const out = await cli(args, { MINDTHREAD_API_URL: m.url });
      assert.equal(out.code, 4);
      assert.ok(!(out.stdout + out.stderr).includes(KEY), out.stdout + out.stderr);
      assert.match(out.stdout + out.stderr, /mt_test_…wxyz/);
    }
  } finally { await m.close(); }
});

test("an API URL with a password never prints the password: errors, the key notice, --json, auth status", async () => {
  const withPw = "https://user:PWSECRET@mindthread.invalid/api/v1";
  for (const args of [["whoami"], ["whoami", "--json"], ["api", "GET", "/me", "--json"], ["auth", "status"], ["auth", "status", "--json"]]) {
    const r = await cli(args, { MINDTHREAD_API_URL: withPw });
    assert.ok(!r.stdout.includes("PWSECRET") && !r.stderr.includes("PWSECRET"), `${args.join(" ")}: ${r.stdout}${r.stderr}`);
    assert.ok(!r.stdout.includes("user:") && !r.stderr.includes("user:"), `${args.join(" ")} shows the user name part`);
  }
  const human = await cli(["whoami"], { MINDTHREAD_API_URL: withPw });
  assert.equal(human.code, 2, "a URL with credentials is refused before any connection");
  assert.match(human.stderr, /contains a user name or password/);
  const status = await cli(["auth", "status", "--json"], { MINDTHREAD_API_URL: withPw });
  assert.equal(JSON.parse(status.stdout).api_url, "https://***@mindthread.invalid/api/v1");
  // plain http with a password is refused by the host rule, and the refusal names only the host
  const http = await cli(["whoami"], { MINDTHREAD_API_URL: "http://user:PWSECRET@example.invalid/api/v1" });
  assert.equal(http.code, 2);
  assert.ok(!http.stderr.includes("PWSECRET"), http.stderr);
});
