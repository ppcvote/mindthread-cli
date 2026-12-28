#!/usr/bin/env node
// Schedules the posts in threads/*.md through the MindThread CLI, each one once.
//
//   node schedule-week.mjs [folder]           dry run: print what would be scheduled. No API key, nothing sent.
//   node schedule-week.mjs [folder] --apply   schedule them (what the workflow runs after a merge)
//
// What was already sent is recorded in scheduled.json on the branch mindthread-scheduled of this
// repository. A post is written there, and the branch pushed, before the post is sent. So running
// again, days later or on another machine, does not schedule it a second time.
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

const BRANCH = "refs/heads/mindthread-scheduled";
const MIN = 60_000;
const LEAD = 35 * MIN; // MindThread treats anything under 30 minutes as "publish now", another permission
const GAP = 10 * MIN; // the shortest distance MindThread accepts between two posts on one account
const RESEND = 23 * 60 * MIN; // MindThread remembers an idempotency key for 24 hours

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const folders = args.filter((a) => !a.startsWith("-"));
if (folders.length > 1 || args.some((a) => a.startsWith("-") && a !== "--apply")) {
  console.error("Usage: node schedule-week.mjs [folder] [--apply]");
  process.exit(2);
}
const DIR = folders[0] ?? "threads";
const KEY = (process.env.MINDTHREAD_API_KEY ?? "").trim();
const TEST_KEY = KEY.startsWith("mt_test_");
const CI = process.env.GITHUB_ACTIONS === "true";

// ── output: everything printed goes through clean() ──────────────────────────

/** One line, without control characters, workflow commands or anything that looks like an API key */
const clean = (s) => {
  let t = stripVTControlCharacters(String(s)).replace(/[\p{Cc}\u2028\u2029]+/gu, " ").replaceAll("##[", "# [");
  if (KEY.length >= 4) t = t.replaceAll(KEY, "[API key]");
  return t.replace(/mt_(live|test|oat)_[A-Za-z0-9_-]{8,}/g, "mt_$1_[hidden]");
};
const summary = [];
/** Indented lines cannot be read as a ::command:: because the text never starts one */
const say = (s = "") => { const t = clean(s).replace(/^(\s*)::/, "$1: :"); console.log(t); summary.push(t); };
const problem = (s, file, line) => {
  process.exitCode = 1;
  const t = clean(s);
  say(`  ✗ ${file ? `${file}${line ? `:${line}` : ""}: ` : ""}${t}`);
  const esc = (v) => String(v).replace(/%/g, "%25").replace(/:/g, "%3A").replace(/,/g, "%2C");
  if (CI) console.log(`::error${file ? ` file=${esc(clean(file))}${line ? `,line=${line}` : ""}` : ""}::${t.replace(/%/g, "%25")}`);
};

// ── reading the Markdown ─────────────────────────────────────────────────────

const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 40);

/** "2027-03-01 09:00" in a time zone → Date; null when that date, time or zone does not exist */
function toDate(day, time, zone) {
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch { return null; }
  const local = (ms) => { const p = Object.fromEntries(fmt.formatToParts(ms).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
  const want = `${day}T${time}`;
  const wall = Date.parse(`${want}Z`);
  if (Number.isNaN(wall)) return null;
  const offset = (ms) => Date.parse(`${local(ms)}Z`) - ms;
  const first = wall - offset(wall);
  return [first, wall - offset(first)].filter((ms) => local(ms) === want).map((ms) => new Date(ms))[0] ?? null;
}

/** One file → its posts. Every mistake is reported with its line number; one mistake stops the whole run. */
function readPosts(name) {
  const file = `${DIR}/${name}`;
  const lines = readFileSync(join(DIR, name), "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
  const bad = (line, msg) => problem(msg, file, line + 1);
  const head = {};
  let i = 0;
  if (lines[0]?.trim() === "---") for (i = 1; i < lines.length && lines[i].trim() !== "---"; i++) {
    const m = /^(\w+):\s*(.*?)\s*$/.exec(lines[i]);
    if (m) head[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  const account = (head.account ?? "").replace(/^@/, "").toLowerCase();
  if (!/^[a-z0-9._]+$/.test(account) || !head.timezone) { bad(0, "start the file with a block like: ---, account: yourbrand, timezone: Asia/Taipei, ---"); return []; }
  if (!toDate("2027-03-01", "12:00", head.timezone)) { bad(0, `unknown time zone "${head.timezone}"; use a name like Asia/Taipei`); return []; }

  const posts = [];
  let p = null;
  for (i += 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (/^#{1,6}(\s|\s*\d{4}-\d)/.test(t)) {
      const m = /^## (\d{4}-\d{2}-\d{2}) ([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
      // A title or notes may stand above the first post; after that, a heading is a mistyped date
      if (!m) { if (p || /^#+\s*\d{4}/.test(t)) bad(i, `"${t.slice(0, 40)}" is not a post heading. Write it as: ## 2027-03-01 09:00`); continue; }
      const at = toDate(m[1], `${m[2]}:${m[3]}`, head.timezone);
      if (!at) bad(i, `${m[1]} ${m[2]}:${m[3]} does not exist in ${head.timezone}`);
      p = { file, line: i, account, at: at?.toISOString() ?? "", when: `${m[1]} ${m[2]}:${m[3]} ${head.timezone}`, body: [], images: [], video: "", topic: "" };
      posts.push(p);
      continue;
    }
    if (!p) continue;
    const opt = p.body.length ? null : /^(image|video|topic):\s*(.+)$/.exec(t);
    if (opt?.[1] === "topic") p.topic = opt[2];
    else if (opt) {
      if (!/^https:\/\/[^\s,]+$/.test(opt[2])) bad(i, `${opt[1]}: needs a public https:// address without commas`);
      else if (opt[1] === "video") p.video = opt[2];
      else p.images.push(opt[2]);
    } else if (/^-{3,}$/.test(t)) bad(i, "a line of dashes would be posted as text; the next ## heading already ends a post");
    else if (t.startsWith("<!--")) bad(i, "comments would be posted as text; put notes above the first ## heading");
    else if (t || p.body.length) p.body.push(lines[i].trimEnd());
  }
  for (const x of posts) {
    x.text = x.body.join("\n").trim();
    x.slot = `${x.account} ${x.at}`;
    x.textHash = sha(x.text);
    x.hash = sha(JSON.stringify([x.text, x.images, x.video, x.topic]));
    if (!x.text && !x.images.length && !x.video) bad(x.line, "this post is empty");
    if (x.images.length > 10) bad(x.line, "Threads takes at most 10 images in one post");
    if (x.images.length && x.video) bad(x.line, "a post can have images or a video, not both");
    if (/mt_(live|test|oat)_[A-Za-z0-9_-]{8,}/.test(x.text)) bad(x.line, "this post contains a MindThread API key; remove it and replace the key");
  }
  if (!posts.length) bad(0, "no posts found. Each post starts with a heading like: ## 2027-03-01 09:00");
  return posts;
}

/** Mistakes that only show when all files are read together */
function checkTogether(posts) {
  const sorted = posts.filter((p) => p.at).sort((a, b) => a.at.localeCompare(b.at));
  sorted.forEach((p, i) => {
    const before = sorted.slice(0, i).filter((q) => q.account === p.account);
    const near = before.find((q) => Date.parse(p.at) - Date.parse(q.at) < GAP);
    if (near) problem(`less than 10 minutes after ${near.file}:${near.line + 1} on the same account`, p.file, p.line + 1);
    const same = p.text && Date.parse(p.at) > Date.now() && before.find((q) => q.textHash === p.textHash && Date.parse(q.at) > Date.now());
    if (same) problem(`same text as ${same.file}:${same.line + 1}`, p.file, p.line + 1);
  });
  return sorted;
}

// ── the record: scheduled.json on its own branch, written without touching the checkout ──────────

const NAME = { GIT_AUTHOR_NAME: "github-actions[bot]", GIT_AUTHOR_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com" };
const gitEnv = { ...process.env, ...NAME, GIT_COMMITTER_NAME: NAME.GIT_AUTHOR_NAME, GIT_COMMITTER_EMAIL: NAME.GIT_AUTHOR_EMAIL, GIT_TERMINAL_PROMPT: "0" };
delete gitEnv.MINDTHREAD_API_KEY;
const git = (a, input) => execFileSync("git", a, { input, encoding: "utf8", env: gitEnv, stdio: ["pipe", "pipe", "pipe"] }).trim();

let tip = "";
let record = {};
/** No branch yet means nothing was sent yet. Any other failure throws: guessing "empty" would post twice. */
function loadRecord() {
  if (!git(["ls-remote", "origin", BRANCH])) return;
  git(["fetch", "--quiet", "origin", BRANCH]);
  tip = git(["rev-parse", "FETCH_HEAD"]);
  record = JSON.parse(git(["show", `${tip}:scheduled.json`]));
  if (!record || typeof record !== "object" || Array.isArray(record)) throw new Error("scheduled.json is not an object");
}
let saved = "";
function saveRecord() {
  if (TEST_KEY) return; // a test key schedules nothing, so there is nothing to remember
  const json = JSON.stringify(Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b))), null, 2) + "\n";
  if (json === saved) return;
  const blob = git(["hash-object", "-w", "--stdin"], json);
  const tree = git(["mktree"], `100644 blob ${blob}\tscheduled.json\n`);
  const commit = git(["commit-tree", tree, ...(tip ? ["-p", tip] : []), "-m", "Record scheduled Threads posts"]);
  git(["push", "--quiet", "origin", `${commit}:${BRANCH}`]); // never forced: a run that lost a race stops here
  tip = commit;
  saved = json;
}

// ── the CLI ──────────────────────────────────────────────────────────────────

/** MINDTHREAD_BIN: path to a dist/index.js to use instead of the installed command (the tests use it) */
function mindthread(a, input = "") {
  const bin = process.env.MINDTHREAD_BIN;
  const r = spawnSync(bin ? process.execPath : "mindthread", [...(bin ? [bin] : []), "--json", ...a], { input, encoding: "utf8", maxBuffer: 32 << 20 });
  if (r.error) throw new Error(`cannot run the mindthread command (${r.error.code}). Install it with: npm install --global mindthread-cli`);
  let body = null;
  try { body = JSON.parse(r.stdout); } catch { /* the exit code still says what happened */ }
  return { code: r.status, body, error: body?.error ?? {} };
}
const why = (r) => `${r.error.message ?? "no readable answer"} [${r.error.code ?? `exit code ${r.code}`}]`;

// ── answers that say for certain that nothing was scheduled; any other error counts as "no clear answer" ──

/** Refusals about one post or account: nothing was scheduled, the next post may still work */
const REFUSED = new Set(["schedule_too_dense", "content_rules_violated", "output_gate_held", "publish_at_in_past", "invalid_publish_at", "invalid_media_urls", "media_conflict", "missing_content", "photo_unavailable", "approval_payload_too_large", "platform_not_supported", "account_not_found", "account_unavailable", "account_paused", "account_not_connected"]);
/** Refusals about the key or plan: nothing was scheduled and the next post would fail too */
const STOP = new Set(["insufficient_scope", "scope_unmapped", "key_revoked", "approval_flood", "approval_not_supported", "post_limit_exceeded", "plan_frozen", "globally_paused", "insecure_api_url", "invalid_api_url", "cross_host_redirect"]);

// ── deciding ─────────────────────────────────────────────────────────────────

const future = (e) => Date.parse(e.at) > Date.now();
/** The post exists, or may exist, in MindThread and has not gone out yet */
const isLive = (e) => future(e) && !["cancelled", "denied", "missed"].includes(e.state);
const DONE = {
  scheduled: "already scheduled",
  waiting: "waiting for your confirmation in MindThread",
  held: "waiting in your MindThread drafts",
  cancelled: "cancelled in MindThread, left alone",
  denied: "you declined it in MindThread, left alone",
  missed: "NOT scheduled: an earlier run was too late for it",
};

/** What to do with one post: send, done, late, blocked (with the record entries that block it) or unknown */
function decide(p, posts) {
  const e = record[p.slot];
  if (!future(p)) {
    if (!e) return { do: "late", note: "NOT scheduled: its time has passed" };
    if (["waiting", "held", "sending"].includes(e.state)) return { do: "late", note: { waiting: "NOT scheduled: it was not confirmed in MindThread before its time", held: "it was left as a draft in MindThread; check whether it went out", sending: "a run got no clear answer for it; check whether it went out" }[e.state] };
    return { do: "done", note: e.state === "scheduled" ? "its time has passed" : DONE[e.state] };
  }
  if (e && e.hash === p.hash) {
    if (e.state === "sending") return Date.now() - Date.parse(e.sent_at) < RESEND ? { do: "send" } : { do: "unknown", blockers: [p.slot] };
    return { do: "done", note: DONE[e.state] };
  }
  if (e && isLive(e)) return { do: "blocked", note: "the text changed after it was scheduled", blockers: [p.slot] };
  const others = Object.entries(record).filter(([slot, x]) => slot !== p.slot && isLive(x));
  const moved = others.filter(([, x]) => p.text && x.text === p.textHash && x.account === p.account);
  if (moved.length) return { do: "blocked", note: "the same text is already scheduled for another time", blockers: moved.map(([s]) => s) };
  const gone = others.filter(([slot, x]) => x.file === p.file && !posts.some((q) => q.slot === slot));
  if (gone.length) return { do: "blocked", note: "a post you removed from this file is still scheduled", blockers: gone.map(([s]) => s) };
  if (Date.parse(p.at) - Date.now() < LEAD) return { do: "late", note: "NOT scheduled: less than 35 minutes away" };
  return { do: "send" };
}

const drafts = () => new Set((mindthread(["schedules", "list", "--status", "draft"]).body?.data?.schedules ?? []).map((x) => x.id));
/** On accounts that review posts first, a confirmed post becomes a draft instead of a scheduled post */
const settled = (data, id) => data?.held_for_review ? { state: "held", id: data.library_item?.id ?? "" } : { state: "scheduled", id: data?.post?.id ?? id ?? "" };

/** Bring the record up to date with the files and with what the owner did in MindThread since the last run */
function refresh(posts) {
  for (const p of posts) if (record[p.slot]) record[p.slot].file = p.file; // the file may have a new name
  for (const [slot, e] of Object.entries(record)) {
    if (e.state !== "waiting") continue;
    const a = mindthread(["approval", e.id]).body?.data;
    const code = a?.result?.error?.code;
    if (a?.status === "executed" && a.result?.ok) Object.assign(e, settled(a.result.data, a.result.post_id));
    else if (a?.status === "denied") e.state = "denied";
    else if (a?.status === "failed" && !REFUSED.has(code) && !STOP.has(code)) Object.assign(e, { state: "sending", sent_at: new Date(0).toISOString() }); // it may have run
    else if (["expired", "cancelled", "failed"].includes(a?.status) && future(e)) delete record[slot]; // nothing was scheduled, so it may be sent again
  }
  // A blocked post is freed only when MindThread shows the old one as cancelled (cancelled posts become drafts)
  const blockers = new Set(posts.flatMap((p) => decide(p, posts).blockers ?? []).filter((x) => record[x].state === "scheduled"));
  if (!blockers.size) return;
  const cancelled = drafts();
  for (const x of blockers) if (cancelled.has(record[x].id)) record[x].state = "cancelled";
}

/** Posts that did not go in turn the run red once, so nobody finds out by accident; later runs only list them */
function reportMissed(posts, plan) {
  for (const p of posts) {
    const d = plan.get(p);
    if (d.do !== "late") continue;
    problem(`${p.when}: ${d.note}`, p.file, p.line + 1);
    record[p.slot] = { ...record[p.slot], state: "missed", account: p.account, at: p.at, when: p.when, file: p.file, hash: p.hash, text: p.textHash };
  }
}

const howToFree = (slot) => {
  const e = record[slot];
  const when = `${e.when} (${e.file})`;
  if (e.state === "scheduled") return `${when}: cancel it with "mindthread schedules cancel ${e.id}" or in MindThread, then run this workflow again`;
  if (e.state === "waiting") return `${when}: decline it at https://mindthread.tw/approve/${e.id}, then run this workflow again`;
  return `${when}: check it in MindThread, delete it there if it exists, then remove "${slot}" from scheduled.json on the branch mindthread-scheduled and run this workflow again`;
};

// ── sending ──────────────────────────────────────────────────────────────────

/** Sends one post. Returns false when the run should stop. */
function send(p, accountId) {
  const old = record[p.slot];
  const attempt = (old?.attempt ?? 1) + (old && old.state !== "sending" ? 1 : 0);
  const e = { state: "sending", account: p.account, at: p.at, when: p.when, file: p.file, hash: p.hash, text: p.textHash, attempt, sent_at: old?.state === "sending" ? old.sent_at : new Date().toISOString() };
  record[p.slot] = e;
  saveRecord(); // throws when the branch cannot be pushed, and then nothing is sent

  const r = mindthread(["post", "-", "--account", accountId, "--at", p.at, "--idempotency-key", `gha_${sha([p.slot, p.hash, attempt].join("\n"))}`,
    ...p.images.flatMap((u) => ["--media", u]), ...(p.video ? ["--video", p.video] : []), ...(p.topic ? [`--topic-tag=${p.topic}`] : [])], p.text);
  const code = r.error.code;
  const label = `${p.when} @${p.account}`;
  const post = r.body?.data?.post ?? r.body?.data ?? {};
  if (r.code === 0 && r.body?.data?.held_for_review) {
    Object.assign(e, { state: "held", id: r.body.data.library_item?.id ?? "" });
    say(`  … ${label}: this account reviews posts first. It is a draft in MindThread and goes out only after you approve it there`);
  } else if (r.code === 0 && (r.body?.test_mode || TEST_KEY)) say(`  ✓ ${label}: accepted (test key: simulated, nothing was scheduled)`);
  else if (r.code === 0) {
    Object.assign(e, { state: "scheduled", id: post.id ?? "" });
    say(`  ✓ ${label}: scheduled (${e.id})`);
    for (const w of r.body?.data?.warnings ?? []) say(`      note: ${w.message}`);
  } else if (r.code === 3 || code === "approval_in_progress") {
    const id = r.error.approval_id ?? r.error.approval?.id ?? "";
    Object.assign(e, { state: "waiting", id });
    say(`  … ${label}: confirm within 24 hours at https://mindthread.tw/approve/${id}`);
  } else if (code === "approval_already_executed") {
    const before = settled(r.error.approval?.result?.data, r.error.approval?.result?.post_id);
    if (drafts().has(before.id)) { // confirmed, cancelled, and now asked for again
      record[p.slot] = { ...e, state: "cancelled", id: before.id, attempt };
      problem("not scheduled: you confirmed and cancelled this exact post in the last 24 hours, and MindThread does not repeat it. Change the text or the time", p.file, p.line + 1);
      return true;
    }
    Object.assign(e, before);
    say(`  ✓ ${label}: already ${before.state === "held" ? "in your MindThread drafts" : "scheduled"}`);
  } else if (code === "approval_denied") {
    e.state = "denied";
    say(`  - ${label}: you declined it in MindThread, left alone`);
  } else if (REFUSED.has(code) || STOP.has(code) || [2, 4, 5].includes(r.code)) {
    if (old) record[p.slot] = old; else delete record[p.slot];
    problem(`not scheduled: ${why(r)}`, p.file, p.line + 1);
    return REFUSED.has(code);
  } else {
    // No clear answer. The record keeps "sending": the next run asks again with the same idempotency key.
    problem(`no clear answer, it may or may not be scheduled: ${why(r)}. Run this workflow again within 23 hours; it will not be scheduled twice`, p.file, p.line + 1);
    return false;
  }
  return true;
}

// ── main ─────────────────────────────────────────────────────────────────────

function printPlan(posts, plan) {
  say(APPLY ? "Plan" : "Dry run: nothing is sent.");
  for (const file of new Set(posts.map((p) => p.file))) {
    const mine = posts.filter((p) => p.file === file);
    if (!mine.some((p) => future(p) || plan.get(p).do === "late")) { say(`${file}: all ${mine.length} posts are in the past`); continue; }
    say(file);
    for (const p of mine) {
      const d = plan.get(p);
      const n = [...p.text].length;
      const extra = [`${n} characters`, n > 500 && "becomes a thread", p.images.length && `${p.images.length} image(s)`, p.video && "video", p.topic && `topic ${p.topic}`].filter(Boolean).join(", ");
      const first = [...clean(p.text.split("\n")[0])];
      say(`  ${{ send: "→", done: "=", late: "-", blocked: "!", unknown: "!" }[d.do]} ${p.when}  @${p.account}  "${first.slice(0, 50).join("")}${first.length > 50 ? "…" : ""}" (${extra})`);
      if (d.do === "unknown") say("      an earlier run got no clear answer for this post, so it is not sent again");
      if (d.note) say(`      ${d.note}`);
      for (const s of d.blockers ?? []) say(`      ${howToFree(s)}`);
      if (/\*\*[^*]+\*\*|\]\(https?:/.test(p.text)) say("      note: Threads shows Markdown such as **bold** or [link](…) as typed");
    }
  }
  const count = [...plan.values()].filter((d) => d.do === "send").length;
  say(`${count} post(s) ${APPLY ? "to schedule" : "would be scheduled"}.`);
}

function main() {
  const files = readdirSync(DIR).filter((f) => f.endsWith(".md") && f.toLowerCase() !== "readme.md").sort();
  const posts = checkTogether(files.flatMap(readPosts));
  if (process.exitCode) { say("Fix the lines above. Nothing was sent."); return; }
  if (APPLY && !KEY) { problem("MINDTHREAD_API_KEY is empty. Add it under Settings, Secrets and variables, Actions. Nothing was sent."); return; }

  try { loadRecord(); } catch (e) {
    if (APPLY) throw e;
    say(`Could not read what was already scheduled (${e.stderr || e.message}), so this list may include posts that were.`);
  }
  const makePlan = () => new Map(posts.map((p) => [p, decide(p, posts)]));
  if (!APPLY) { printPlan(posts, makePlan()); return; }

  try {
    refresh(posts);
    const plan = makePlan();
    printPlan(posts, plan);
    reportMissed(posts, plan);
    const todo = posts.filter((p) => plan.get(p).do === "send");
    if (todo.length) {
      const r = mindthread(["accounts"]);
      if (r.code !== 0) { problem(`cannot list your accounts: ${why(r)}. Nothing was sent.`); return; }
      const ids = new Map((r.body?.data?.accounts ?? []).map((a) => [String(a.threads_username ?? "").replace(/^@/, "").toLowerCase(), a.id]));
      const missing = todo.find((p) => !ids.has(p.account));
      if (missing) { problem(`@${missing.account} is not connected to this MindThread key. Nothing was sent.`, missing.file, 1); return; }
      say("Scheduling");
      const stopped = todo.findIndex((p) => !send(p, ids.get(p.account)));
      if (stopped >= 0 && stopped < todo.length - 1) say(`  Stopped. ${todo.length - 1 - stopped} post(s) were not sent; the next run picks them up.`);
    }
    const stuck = [...plan.values()].filter((d) => d.blockers).length;
    if (stuck) problem(`${stuck} post(s) need you to look at an earlier one first, see the lines marked "!" above`);
  } finally { saveRecord(); }
}

try { main(); } catch (e) {
  // stderr of git says why (for example a rule that forbids new branches)
  problem(`${e.stderr ? `git: ${e.stderr}` : e.message}. No further post was sent.`);
}
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary.map((l) => `    ${l}`).join("\n")}\n`);
