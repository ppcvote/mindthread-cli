// What has to agree before a release: version numbers, the key page link, example dates, and the
// note that drafts from a test key are placeholder text. Offline (one local mock server).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const read = (f) => readFileSync(join(root, f), "utf8");
const VERSION = JSON.parse(read("package.json")).version;
const KEY_PAGE = "https://mindthread.tw/login?next=/settings/developers";
const DOCS = ["README.md", "docs/agent-setup.md", "skills/mindthread/SKILL.md", "examples/claude-code.sh"];

function cli(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [join(root, "dist/index.js"), ...args], {
      env: { ...process.env, MINDTHREAD_API_KEY: "", MINDTHREAD_API_URL: "", MINDTHREAD_ACCOUNT: "", MINDTHREAD_JSON: "", MINDTHREAD_CONFIG_DIR: join(mkdtempSync(join(tmpdir(), "mt-rel-")), "cfg"), ...env },
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    child.stdin.end();
  });
}

test("package, lock file, skill and changelog carry the same version", () => {
  const lock = JSON.parse(read("package-lock.json"));
  assert.equal(lock.version, VERSION);
  assert.equal(lock.packages[""].version, VERSION);
  assert.equal(/^version: (.+)$/m.exec(read("skills/mindthread/SKILL.md").replace(/\r/g, ""))?.[1], VERSION);
  assert.match(read("CHANGELOG.md"), new RegExp(`^## ${VERSION.replaceAll(".", "\\.")} `, "m"));
  assert.doesNotMatch(read("CHANGELOG.md"), /^## Unreleased/m);
});

test("the docs do not say npm is behind, link to the key page, and use no past example date", () => {
  for (const f of DOCS) {
    const s = read(f);
    assert.doesNotMatch(s, /not published yet|npm currently has|npm 上目前是/, f);
    assert.doesNotMatch(s, /mindthread\.tw\/settings \(/, f);
    for (const [, d] of s.matchAll(/--at (\d{4}-\d{2}-\d{2})T/g)) assert.ok(d >= "2027-01-01", `${f}: --at ${d}`);
  }
  for (const f of DOCS.slice(0, 3)) assert.ok(read(f).includes(KEY_PAGE), f);
});

test("a missing key links straight to the API key page", async () => {
  const r = await cli(["whoami"]);
  assert.equal(r.code, 4);
  assert.ok(r.stderr.includes(KEY_PAGE), r.stderr);
});

test("drafts from a test key are marked as placeholder text on stderr; live drafts are not", async () => {
  const server = createServer((req, res) => {
    const isTest = req.headers.authorization?.includes("mt_test_");
    const data = req.url.endsWith("/generate-thread") ? { thread_parts: [{ text: "one" }, { text: "two" }] } : { contents: [{ text: "hello" }] };
    req.resume().on("end", () => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ ok: true, data, ...(isTest ? { test_mode: true } : {}) })); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const MINDTHREAD_API_URL = `http://127.0.0.1:${server.address().port}`;
  try {
    const run = (key, ...args) => cli(args, { MINDTHREAD_API_URL, MINDTHREAD_API_KEY: key });
    const [t, tt, live, json] = await Promise.all([
      run("mt_test_abcdefghijkl", "generate", "x"),
      run("mt_test_abcdefghijkl", "thread", "generate", "x"),
      run("mt_live_abcdefghijkl", "generate", "x"),
      run("mt_test_abcdefghijkl", "--json", "generate", "x"),
    ]);
    for (const r of [t, tt]) { assert.equal(r.code, 0, r.stderr); assert.match(r.stderr, /placeholder text/); assert.doesNotMatch(r.stdout, /placeholder/); }
    assert.equal(live.code, 0, live.stderr);
    assert.doesNotMatch(live.stderr, /placeholder/);
    assert.equal(JSON.parse(json.stdout).test_mode, true);
  } finally { server.close(); }
});
