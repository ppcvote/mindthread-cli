# Changelog

## 0.5.1 (January 2027)

Includes the changes listed under 0.4.1 and 0.5.0, which were not published to npm.

- `post --dry-run` previews the scheduling request locally without a key, and says what to do next. Command help includes examples. JSON usage errors include a next step and `events --follow --json` keeps terminal errors on one line.
- The agent guide covers human confirmation and the GitHub Actions example previews a week of posts from Markdown.
- **Security:** the API key is sent only over `https://` (plain `http://` only to `localhost`, `127.0.0.1` or `::1`), and a redirect is followed only within the same origin or between `https://` mindthread.tw hosts; any other stops with `cross_host_redirect` (exit code 1). A custom `MINDTHREAD_API_URL` is named on stderr before the key goes there, and a URL that contains a user name or password is refused. Versions up to 0.4.0 sent the key to whatever URL was set, `http://` included. If you used one with a custom URL you do not trust, replace the key.
- **Security:** a malformed key (one with a space or a line break inside, for example) is refused before anything is sent, with exit code 4. Up to 0.4.0 the error text for a key with a line break in it could contain the whole key, on stderr and in `--json` output. If that happened in a log other people can read, replace the key. Messages now show at most the prefix and the last 4 characters, and never a password from the URL.
- Messages about a missing, rejected or disabled key link straight to the API key page.
- Without `--json`, `generate` and `thread generate` say on stderr when the drafts come from a test key, because those are placeholder text and not AI writing.
- The skill and docs match API 1.23.0: new live keys ask the owner before scheduling (exit code 3), posts on one account need 10 minutes between them, and there is guidance for the codes `schedule_too_dense`, `daily_api_cap_reached`, `duplicate_publish`, `account_paused`, `globally_paused` and `plan_frozen`. The skill also shows how to read an account's top posts and brand document before drafting.
- README: Claude Code connects to the MCP server without a key. New prompt templates for best posts, a brand interview, a content map and read-only drafting (recipes A to D), in Traditional Chinese; recipe D is also in English in [docs/agent-setup.md](docs/agent-setup.md).

## 0.5.0 (2026-11-04, not published to npm)

- `patrol pending` reads the real API shape: `post` is the post text and `post_author`, `posted_at` and `permalink` sit beside it. Before, the post text was never printed. It now prints the author and time on a `by:` line and the Threads link; the older object shape still works.
- `approval <id>` prints `link:` with `result.permalink` once an approved publish has run (the URL Threads returned).
- New [docs/agent-setup.md](docs/agent-setup.md): Claude Code, Cursor and OpenClaw setup (hosted MCP, stdio bridge, CLI plus skill), a first test with a sandbox key, a table of common errors and what an agent should do, and the newer response fields (API 1.17.0 `warnings[]`, 1.18.0 `changed_since_last_viewed` and how views are recorded, the 2026-11-02 daily 429 body with `suggested_poll_interval_seconds`, `permalink`, 1.19.0 batch approve, 1.20.0 reply library, 1.21.0 random posting times).
- New [examples/](examples/): Claude Code commands, Claude Desktop and Cursor MCP configs (hosted and stdio), an OpenClaw environment file.
- README: "Connect it to your agent" table, warnings and permalink notes for agents, a `mindthread api` example for 1.21.0 random posting times. The skill tells agents to hand over `permalink`.

## 0.4.1 (2026-11-02, not published to npm)

- Every call counts against the key's daily quota, including `events` polls that return nothing (free keys: 50 calls a day). `events --follow` used to poll every 60 s by default, which spends a free key's day in under an hour. The default interval now follows the key's daily quota from `X-RateLimit-Limit`: every 30 min up to 100/day, 15 min up to 200, 5 min up to 500, 2 min up to 1,000, 1 min above. It prints the interval once, and warns when an explicit `--interval` makes more calls a day than the quota.
- A daily 429 during `--follow` pauses until `reset_at` (00:00 Asia/Taipei) with one clear line, instead of polling again; other rate limits wait `retry_after_seconds`.
- A daily 429 on any other command says when the quota resets, to stop until then, and the suggested poll interval (API `suggested_poll_interval_seconds`).

## 0.4.0 (2026-10-27)

- `patrol approve` takes several ids (up to 50) or `--all -a <account>` and calls the API 1.19.0 batch approve. A batch sends at most the account's replies left today; flagged drafts (`needs_individual`: political, self_harm, pii, promo, flagged) are never sent in a batch and are listed as left pending, to approve one id at a time. One id still uses the single route and accepts `--reply`. Batch approve needs `patrol:reply_send` set to allow.
- `patrol pending` marks drafts that need individual approval and prints the daily cap and how many replies are left today.

## 0.3.0 (2026-10-27)

- Prints API 1.18.0 `changed_since_last_viewed` with the removed (`-`) and added (`+`) sentences, up to 5 each, plus `~ media changed` or `~ publish time: old → new`. Shown after `queue approve` (one id or many), `queue edit`, and per item in `schedules list` and `queue list`; never blocks and never changes the exit code. The skill tells agents to show the difference to the user before releasing.
- Prints API 1.17.0 warnings, one line each and without changing the exit code: `off_hours` when a scheduled time is outside the account's usual posting hours, `stale_time_reference` when the text says "yesterday" or "last week" and publishes on a later day. Shown after `post` and per item in `queue list`; `--json` keeps the envelope untouched.

## 0.2.0 (2026-10-26)

First npm release.

- Renamed the package to `mindthread-cli`; the command is `mindthread`.
- Rebuilt against MindThread API 1.16.1: `post` (now, at a time, relative `+2h`, best slot; images, carousels, video, topic tags), `queue` (publishing library), `schedules`, `thread`, `insights`, `patrol` (pending reply review, approve, reject, keyword suggestions, log, stats), `events --follow`, `webhooks`, `experiments`, `settings`, `usage`, `approval`, `connect-link`, and a raw `api` command for any endpoint.
- `--json` on every command prints the API envelope unchanged; stable exit codes (3 = waiting for the owner's approval, 4 = key problem, 5 = rate limited).
- Errors explain what to do: approval links, permission fixes, rate-limit retry times, content-rule violations, request ids.
- The API key comes from `MINDTHREAD_API_KEY` or `mindthread auth login` (hidden prompt, saved with owner-only permissions); it is never printed in full.
- Accounts can be picked by `@handle`, id or `MINDTHREAD_ACCOUNT`.
- Stdin is only read when asked for (`-`), so agents never hang.
- Ships an OpenClaw / ClawHub skill (`skills/mindthread/SKILL.md`).
- Contract tests against a mock server and against the live OpenAPI document.

## 0.1.0 (2026-03-18)

Unreleased prototype (`mt` command).
