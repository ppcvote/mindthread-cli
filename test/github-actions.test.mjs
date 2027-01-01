// examples/github-actions: the script against a mock API, with the real CLI and a real git remote on disk.
// What must hold: a post is never scheduled twice, a dry run sends nothing, and the key is never printed.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const path = (f) => fileURLToPath(new URL(`../${f}`, import.meta.url));
const SCRIPT = path("examples/github-actions/schedule-week.mjs");
const YML = readFileSync(path("examples/github-actions/threads-week.yml"), "utf8");
const KEY = "mt_live_FAKEKEY000000000000000wxyz";
const ACC = "AAAAAAAAAAAAAAAAAAA1";
const BRANCH = "mindthread-scheduled";

const git = (cwd, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const plus = (hours) => new Date(Date.now() + hours * 3600_000).toISOString().slice(0, 16).replace("T", " ");
const week = (...posts) => `---\naccount: "@Brand_One"\ntimezone: UTC\n---\n# Notes\n\n${posts.map(([when, text]) => `## ${when}\n\n${text}\n`).join("\n")}`;

/** A repository with a remote, a mock MindThread that behaves like the API, and a way to run the script on a fresh runner */
async function setup(files, { key = KEY } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "mt-gha-"));
  const remote = join(dir, "remote.git");
  git(dir, "init", "-q", "--bare", "-b", "main", remote);
  let clones = 0;
  const checkout = () => { const d = join(dir, `runner${++clones}`); git(dir, "clone", "-q", remote, d); mkdirSync(join(d, "threads"), { recursive: true }); return d; };
  const state = { files };
  const api = { posts: [], idem: new Map(), calls: [], approvals: new Map(), drafts: [], override: null };
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const u = new URL(req.url, "http://x");
      const call = { method: req.method, path: u.pathname, query: u.searchParams, body: raw ? JSON.parse(raw) : undefined };
      api.calls.push(call);
      const reply = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
      if (api.override?.(call, reply, res)) return;
      if (u.pathname === "/accounts") return reply(200, { ok: true, data: { accounts: [{ id: ACC, threads_username: "@brand_one" }] } });
      if (u.pathname === "/schedules") return reply(200, { ok: true, data: { schedules: u.searchParams.get("status") === "draft" ? api.drafts.map((id) => ({ id })) : [] } });
      if (u.pathname.startsWith("/approvals/")) { const a = api.approvals.get(u.pathname.split("/")[2]); return a ? reply(200, { ok: true, data: a }) : reply(404, { error: { code: "not_found", message: "no" } }); }
      if (u.pathname === "/content/publish") {
        const k = call.body.idempotency_key;
        if (!api.idem.has(k)) { api.posts.push(call.body); api.idem.set(k, `post${api.posts.length}`); }
        return reply(200, { ok: true, data: { post: { id: api.idem.get(k), status: "scheduled" }, warnings: [] }, ...(key.startsWith("mt_test_") ? { test_mode: true } : {}) });
      }
      reply(404, { error: { code: "not_found", message: "no" } });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const run = (args = ["--apply"], env = {}) => new Promise((resolve) => {
    const cwd = checkout();
    for (const [f, s] of Object.entries(state.files)) writeFileSync(join(cwd, "threads", f), s);
    const summaryFile = join(cwd, "summary.md");
    const child = spawn(process.execPath, [SCRIPT, "threads", ...args], { cwd, env: { ...process.env, MINDTHREAD_API_KEY: key, MINDTHREAD_API_URL: `http://127.0.0.1:${server.address().port}`, MINDTHREAD_BIN: path("dist/index.js"), MINDTHREAD_CONFIG_DIR: join(dir, "cfg"), GITHUB_ACTIONS: "true", GITHUB_STEP_SUMMARY: summaryFile, ...env } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => {
      const all = out + (existsSync(summaryFile) ? readFileSync(summaryFile, "utf8") : "");
      assert.ok(!all.includes(key || "\0"), "the key is never printed");
      resolve({ code, out });
    });
  });
  const hasRecord = () => git(remote, "branch", "--list", BRANCH) !== "";
  const record = () => JSON.parse(git(remote, "show", `${BRANCH}:scheduled.json`));
  const editRecord = (fn) => {
    const d = checkout(), r = record();
    fn(r);
    git(d, "checkout", "-q", BRANCH);
    writeFileSync(join(d, "scheduled.json"), JSON.stringify(r));
    git(d, "commit", "-qam", "edit"); git(d, "push", "-q", "origin", BRANCH);
  };
  return { api, state, run, record, hasRecord, editRecord, remote, close: () => { server.closeAllConnections?.(); server.close(); } };
}
const withRepo = (files, fn, opts) => async () => { const s = await setup(typeof files === "function" ? files() : files, opts); try { await fn(s); } finally { s.close(); } };
const two = () => ({ "a.md": week([plus(50), "First post"], [plus(74), "Second post"]) });

// Every test has its own folder, remote and server, so four can run at a time
describe("examples/github-actions", { concurrency: 4 }, () => {

test("dry run: prints which posts would go out, needs no key, calls no API, writes no record", withRepo(two, async ({ api, run, hasRecord }) => {
  const r = await run([], { MINDTHREAD_API_KEY: "" });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Dry run: nothing is sent/);
  assert.match(r.out, /→ .*@brand_one {2}"First post"/);
  assert.match(r.out, /2 post\(s\) would be scheduled/);
  assert.equal(api.calls.length, 0);
  assert.equal(hasRecord(), false);
}));

test("running again schedules nothing twice, on a new runner and after the 24 hours of the idempotency key", withRepo(two, async ({ api, run, record, state }) => {
  const a = await run();
  assert.equal(a.code, 0, a.out);
  assert.deepEqual(api.posts.map((p) => [p.account_id, p.text]), [[ACC, "First post"], [ACC, "Second post"]]);
  assert.ok(api.posts.every((p) => p.publish_at.endsWith("Z") && !p.publish_now));
  assert.deepEqual(Object.values(record()).map((e) => [e.state, e.id]), [["scheduled", "post1"], ["scheduled", "post2"]]);
  assert.ok(!JSON.stringify(record()).includes(KEY));

  api.idem.clear(); // MindThread has forgotten the keys
  const sent = api.calls.length;
  const b = await run();
  assert.equal(b.code, 0, b.out);
  assert.equal(api.calls.length, sent, "no API call at all");
  assert.match(b.out, /0 post\(s\) to schedule/);
  assert.match((await run([])).out, /already scheduled/); // the pull request preview knows too

  state.files["b.md"] = week([plus(100), "Third post"]); // next week's file is added
  assert.equal((await run()).code, 0);
  assert.equal(api.posts.length, 3);
}));

test("no clear answer: the next run repeats the same idempotency key; after 23 hours it is not sent again", withRepo(two, async ({ api, run, record, editRecord }) => {
  let cut = true;
  // MindThread schedules the post but the connection breaks before the answer
  api.override = (c, _reply, res) => { if (c.path !== "/content/publish" || !cut) return false; cut = false; api.posts.push(c.body); api.idem.set(c.body.idempotency_key, "post1"); res.destroy(); return true; };
  const a = await run();
  assert.equal(a.code, 1);
  assert.match(a.out, /no clear answer/);
  assert.deepEqual(Object.values(record()).map((e) => e.state), ["sending"]); // the second one was not tried
  const b = await run();
  assert.equal(b.code, 0, b.out);
  assert.deepEqual(api.posts.map((p) => p.text), ["First post", "Second post"]);

  editRecord((r) => { const e = Object.values(r)[0]; e.state = "sending"; e.sent_at = new Date(Date.now() - 24 * 3600_000).toISOString(); });
  api.idem.clear();
  const c = await run();
  assert.equal(c.code, 1);
  assert.match(c.out, /not sent again/);
  assert.equal(api.posts.length, 2);
}));

test("nothing is sent when the record cannot be saved or read", withRepo(two, async ({ api, run, remote }) => {
  const hook = join(remote, "hooks", "pre-receive");
  mkdirSync(join(remote, "hooks"), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\necho branch rule says no >&2\nexit 1\n"); chmodSync(hook, 0o755);
  const a = await run();
  assert.equal(a.code, 1);
  assert.match(a.out, /branch rule says no/);
  assert.equal(api.posts.length, 0);

  writeFileSync(hook, "#!/bin/sh\nexit 0\n");
  await run();
  assert.equal(api.posts.length, 2);
  api.idem.clear();
  const d = join(remote, "..", "breaker"); // a damaged record must not count as an empty one
  git(join(remote, ".."), "clone", "-q", "-b", BRANCH, remote, d);
  writeFileSync(join(d, "scheduled.json"), "{ oops"); git(d, "commit", "-qam", "x"); git(d, "push", "-q");
  assert.equal((await run()).code, 1);
  assert.equal(api.posts.length, 2);
}));

test("changed text, moved time and removed posts are held until the old one is cancelled in MindThread", async () => {
  const t1 = plus(50), t2 = plus(60);
  await Promise.all([
    ["changed", week([t1, "New text"]), /text changed after/],
    ["moved", week([t2, "Old text"]), /same text is already scheduled/],
    ["changed and moved", week([t2, "New text"]), /removed from this file is still scheduled/],
  ].map(async ([name, after, expected]) => {
    const s = await setup({ "a.md": week([t1, "Old text"]) });
    try {
      assert.equal((await s.run()).code, 0);
      s.state.files["a.md"] = after;
      const held = await s.run();
      assert.equal(held.code, 1, name);
      assert.match(held.out, expected, name);
      assert.match(held.out, /mindthread schedules cancel post1/, name);
      assert.equal(s.api.posts.length, 1, name);
      s.api.drafts.push("post1"); // the owner cancels it
      const freed = await s.run();
      assert.equal(freed.code, 0, `${name}: ${freed.out}`);
      assert.equal(s.api.posts.length, 2, name);
    } finally { s.close(); }
  }));
});

test("a post cancelled in MindThread stays cancelled while the file is unchanged", withRepo(two, async ({ api, run }) => {
  await run();
  api.drafts.push("post1"); api.idem.clear();
  assert.equal((await run()).code, 0);
  assert.equal(api.posts.length, 2);
}));

test("a key that asks first: link in the log, no second request; expired asks again, declined does not", withRepo(() => ({ "a.md": week([plus(50), "Ask me"]) }), async ({ api, run, record }) => {
  let n = 0;
  api.override = (c, reply) => { if (c.path !== "/content/publish") return false; const id = `apr_${++n}`; api.approvals.set(id, { id, status: "pending" }); reply(403, { error: { code: "approval_required", message: "confirm", approval_id: id, approval: { id } } }); return true; };
  const a = await run();
  assert.equal(a.code, 0, a.out);
  assert.match(a.out, /https:\/\/mindthread\.tw\/approve\/apr_1/);
  await run();
  assert.equal(n, 1);
  api.approvals.get("apr_1").status = "expired";
  await run();
  assert.equal(n, 2);
  api.approvals.get("apr_2").status = "denied";
  assert.match((await run()).out, /declined/);
  assert.equal(n, 2);
  assert.equal(Object.values(record())[0].state, "denied");
}));

test("refusals: one bad post does not stop the others, a key or plan problem does; both can be retried", withRepo(two, async ({ api, run }) => {
  let code = "content_rules_violated";
  api.override = (c, reply) => { if (c.path !== "/content/publish" || !code || (code === "content_rules_violated" && c.body.text !== "First post")) return false; reply(422, { error: { code, message: `no ${KEY}` } }); return true; };
  const a = await run();
  assert.equal(a.code, 1);
  assert.match(a.out, /::error file=threads\/a\.md,line=\d+::not scheduled: no /);
  assert.deepEqual(api.posts.map((p) => p.text), ["Second post"]);
  code = "";
  assert.equal((await run()).code, 0);
  assert.deepEqual(api.posts.map((p) => p.text), ["Second post", "First post"]);
}));

test("a plan or key refusal stops the run after one request", withRepo(two, async ({ api, run }) => {
  api.override = (c, reply) => { if (c.path !== "/content/publish") return false; reply(403, { error: { code: "insufficient_scope", message: "denied" } }); return true; };
  const r = await run();
  assert.equal(r.code, 1);
  assert.match(r.out, /1 post\(s\) were not sent/);
  assert.equal(api.calls.filter((c) => c.path === "/content/publish").length, 1);
}));

test("a test key simulates and leaves no record, so a live key schedules everything later", withRepo(two, async ({ run, hasRecord }) => {
  const r = await run();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /test key: simulated/);
  assert.equal(hasRecord(), false);
}, { key: "mt_test_FAKEKEY000000000000000wxyz" }));

test("past posts and posts under 35 minutes away are listed as not scheduled", withRepo(() => ({ "a.md": week([plus(-5), "Gone"], [plus(0.3), "Too close"], [plus(50), "Fine"]) }), async ({ api, run }) => {
  assert.equal((await run([])).out.match(/NOT scheduled/g).length, 2);
  const r = await run();
  assert.equal(r.code, 1, "red once, so a missed post is noticed");
  assert.equal(r.out.match(/::error .*NOT scheduled/g).length, 2);
  assert.deepEqual(api.posts.map((p) => p.text), ["Fine"]);
  const again = await run();
  assert.equal(again.code, 0, again.out);
  assert.equal(api.posts.length, 1);
}));

test("a post nobody confirmed before its time turns the run red once; a confirmed one does not", withRepo(() => ({ "a.md": week([plus(-2), "Asked"], [plus(-4), "Confirmed"]) }), async ({ api, state, run, editRecord, record }) => {
  const files = state.files;
  state.files = { "seed.md": week([plus(50), "Seed"]) };
  await run(); // creates the record
  state.files = files;
  const at = (h) => `${plus(h).replace(" ", "T")}:00.000Z`;
  editRecord((r) => { for (const [h, id] of [[-2, "apr_1"], [-4, "apr_2"]]) r[`brand_one ${at(h)}`] = { state: "waiting", id, account: "brand_one", at: at(h), when: plus(h), file: "threads/a.md", hash: "x", text: "x", attempt: 1 }; });
  api.approvals.set("apr_1", { status: "expired" });
  api.approvals.set("apr_2", { status: "executed", result: { ok: true, post_id: "p9", data: { post: { id: "p9" } } } });
  const a = await run();
  assert.equal(a.code, 1);
  assert.equal(a.out.match(/::error .*not confirmed/g).length, 1);
  assert.deepEqual(Object.values(record()).map((e) => e.state).sort(), ["missed", "scheduled", "scheduled"]);
  assert.equal((await run()).code, 0);
}));

test("accounts that review first: a confirmed post that became a draft is not called scheduled", withRepo(() => ({ "a.md": week([plus(50), "Hold me"]) }), async ({ api, run, record }) => {
  api.override = (c, reply) => { if (c.path !== "/content/publish") return false; api.approvals.set("apr_1", { status: "executed", result: { ok: true, post_id: null, data: { post: { id: null }, held_for_review: true, library_item: { id: "lib1" } } } }); reply(403, { error: { code: "approval_required", message: "confirm", approval_id: "apr_1" } }); return true; };
  await run();
  assert.match((await run()).out, /waiting in your MindThread drafts/);
  assert.deepEqual(Object.values(record()).map((e) => [e.state, e.id]), [["held", "lib1"]]);
}));

test("confirmed, cancelled, then asked for again within 24 hours: reported as not scheduled", withRepo(() => ({ "a.md": week([plus(50), "Back again"]) }), async ({ api, run }) => {
  api.drafts.push("p1");
  api.override = (c, reply) => { if (c.path !== "/content/publish") return false; reply(409, { error: { code: "approval_already_executed", message: "ran", approval: { result: { ok: true, post_id: "p1", data: { post: { id: "p1" } } } } } }); return true; };
  const r = await run();
  assert.equal(r.code, 1);
  assert.match(r.out, /MindThread does not repeat it/);
}));

test("renaming the file does not lose track of its posts", withRepo(() => ({ "a.md": week([plus(50), "Old text"]) }), async ({ api, run, state }) => {
  await run();
  state.files = { "b.md": state.files["a.md"] };
  assert.equal((await run()).code, 0);
  state.files = { "b.md": week([plus(60), "New text"]) };
  assert.match((await run()).out, /removed from this file is still scheduled/);
  assert.equal(api.posts.length, 1);
}));

test("mistakes in the Markdown stop the whole run before anything is sent", async () => {
  const t = plus(50);
  const near = new Date(Date.parse(`${t.replace(" ", "T")}Z`) + 5 * 60_000).toISOString().slice(0, 16).replace("T", " ");
  const cases = [
    [week([t, "a"], ["2099-13-40 09:00", "b"]), /does not exist/],
    [week([t, "a\n\n##2099-01-01 9:00\nb"]), /not a post heading/],
    [week([t, "a\n\n## Tuesday\nb"]), /not a post heading/],
    [week([t, "a"], [t, "b"]), /less than 10 minutes/],
    [week([t, "a"], [near, "b"]), /less than 10 minutes/],
    [week([t, "a"], [plus(60), "a"]), /same text/],
    [week([t, ""]), /empty/],
    [week([t, "a\n---\nb"]), /line of dashes/],
    [week([t, "image: http://x.test/a.png\na"]), /https/],
    [week([t, `my key is ${KEY}`]), /contains a MindThread API key/],
    [week([t, "a"]).replace("UTC", "Mars/Base"), /unknown time zone/],
    [`## ${t}\n\na\n`, /start the file with/],
    [week(), /no posts found/],
  ];
  const s = await setup({});
  try {
    while (cases.length) await Promise.all(cases.splice(0, 4).map(async ([text, expected]) => {
      s.state.files = { "bad.md": text, "good.md": week([plus(90), "good"]) }; // run() copies the files before it waits
      const r = await s.run();
      assert.equal(r.code, 1, String(expected));
      assert.match(r.out, expected);
    }));
    assert.equal(s.api.calls.length, 0);
  } finally { s.close(); }
});

test("local times follow the time zone through daylight saving; a skipped hour is an error", withRepo({
  "a.md": "---\naccount: brand_one\ntimezone: America/New_York\n---\n## 2099-01-05 09:00\n\nwinter\n\n## 2099-07-06 09:00\nimage: https://x.test/a.png\ntopic: work\n#1 rule: rest\n\n::error::x ##[group]y\n",
}, async ({ api, run, state }) => {
  const r = await run();
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(api.posts.map((p) => p.publish_at), ["2099-01-05T14:00:00.000Z", "2099-07-06T13:00:00.000Z"]);
  assert.deepEqual([api.posts[1].media_urls, api.posts[1].topic_tag, api.posts[1].text], [["https://x.test/a.png"], "work", "#1 rule: rest\n\n::error::x ##[group]y"]);
  assert.doesNotMatch(r.out, /^\s*::error|##\[/m);
  state.files["a.md"] = "---\naccount: brand_one\ntimezone: America/New_York\n---\n## 2026-03-08 02:30\n\nx\n";
  assert.match((await run([])).out, /does not exist in America\/New_York/);
}));

test("the workflow gives the key to one step only, never to pull requests, and pins what it installs", () => {
  const [head, dry, schedule] = YML.split(/^ {2}(?:dry-run|schedule):$/m);
  assert.doesNotMatch(YML, /pull_request_target/);
  assert.match(head, /^permissions: \{\}$/m);
  assert.doesNotMatch(dry, /secrets\.|write|--apply/);
  assert.equal(YML.match(/secrets\./g).length, 1);
  assert.match(schedule.trimEnd(), /--apply\n {8}env:\n {10}MINDTHREAD_API_KEY: \$\{\{ secrets\.MINDTHREAD_API_KEY \}\}$/);
  for (const [, ref] of YML.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/);
  assert.equal(/mindthread-cli@(\S+)/.exec(YML)[1], JSON.parse(readFileSync(path("package.json"), "utf8")).version);
});

test("the sample week is valid", withRepo({ "2027-03-01.md": readFileSync(path("examples/github-actions/threads/2027-03-01.md"), "utf8") }, async ({ run }) => {
  const r = await run([]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 post/);
}));

});
