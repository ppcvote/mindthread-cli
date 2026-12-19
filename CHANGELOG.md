# Changelog

## Unreleased

- **The API key is checked before it is sent, and never printed.** A key that is not one line of printable characters (a line break or tab inside it, for example) is refused before any request with `invalid_key_format` (exit code 4). The message gives only where the key came from and its length. Before, the HTTP library's own error text, which contained the whole key, was printed as `Cannot reach …` on stderr and in the `--json` output. Any copy of the key in a network error or in an error body from the server is shown masked, and `auth status` / `auth login` show at most the fixed prefix and the last 4 characters.
- **A password in the API URL is no longer printed, and such a URL is refused.** If `MINDTHREAD_API_URL` or `apiUrl` in the config file carries a user name or password (`https://user:pass@host/…`, in any spelling the URL parser accepts), the CLI stops with `invalid_api_url` (exit code 2) before any connection, and the message does not repeat the address. Where an address is still shown (`auth status`, `--json` `api_url`), it is rebuilt from the parsed URL as scheme, host and path (credentials as `***@`, query and fragment dropped); an address that does not parse is shown as `(invalid URL)`. Before, the credentials were hidden by a text match that missed several spellings.
- **Security fix (may affect a custom `MINDTHREAD_API_URL`)**: the CLI used to send the API key to whatever host `MINDTHREAD_API_URL` (or `apiUrl` in the config file) pointed at, over plain `http://` too, and the README said the key was only sent to mindthread.tw. Now:
  - A non-`https://` API URL is refused before any connection (exit code 2, error `insecure_api_url`, nothing sent). Plain `http://` is still allowed for `localhost`, `127.0.0.1` and `::1`. An unparseable URL fails with `invalid_api_url` (exit code 2).
  - When the host is not mindthread.tw or a subdomain of it, one line on stderr names the host before the key is sent (`Note: the API key will be sent to <host> …`). stdout and `--json` output are unchanged.
  - Redirects are followed by the CLI itself, up to 5: only to the same origin, or between `https://` mindthread.tw hosts. A redirect to any other host stops with `cross_host_redirect` (exit code 1) and nothing is sent to that host, whatever the installed Node version's `fetch` would do. 303, and 301/302 after a POST, continue as a GET without a body, like `fetch`.
  - Who is affected: only setups with a custom API URL. An `http://` URL to a host other than loopback stops working and must switch to `https://`. A custom `https://` host keeps working and gets the stderr note. The default URL behaves as before.

- docs: README section "Research, plan and schedule in Claude" with the three Traditional Chinese prompt templates (best posts, brand interview, content map) for the MindThread API 1.22.0 tools get_top_posts, save_brand_doc and get_brand_doc. No CLI code change; npm not published.
- docs: recipe D "pull your best posts first, then draft" (read permission only; tools list_accounts and get_top_posts), in Traditional Chinese in the README and in English with its common mistakes in [docs/agent-setup.md](docs/agent-setup.md). [docs/agent-setup.md](docs/agent-setup.md) now notes the two test-key reads that are not real data: `get_top_posts` returns three sample posts (`data_source: mock`) and brand documents live in a sandbox copy.

## 0.5.0 (unreleased, prepared 2026-11-04)

- `patrol pending` reads the real API shape: `post` is the post text and `post_author`, `posted_at` and `permalink` sit beside it. Before, the post text was never printed. It now prints the author and time on a `by:` line and the Threads link; the older object shape still works.
- `approval <id>` prints `link:` with `result.permalink` once an approved publish has run (the URL Threads returned).
- New [docs/agent-setup.md](docs/agent-setup.md): Claude Code, Cursor and OpenClaw setup (hosted MCP, stdio bridge, CLI plus skill), a first test with a sandbox key, a table of common errors and what an agent should do, and the newer response fields (API 1.17.0 `warnings[]`, 1.18.0 `changed_since_last_viewed` and how views are recorded, the 2026-11-02 daily 429 body with `suggested_poll_interval_seconds`, `permalink`, 1.19.0 batch approve, 1.20.0 reply library, 1.21.0 random posting times).
- New [examples/](examples/): Claude Code commands, Claude Desktop and Cursor MCP configs (hosted and stdio), an OpenClaw environment file.
- README: "Connect it to your agent" table, warnings and permalink notes for agents, a `mindthread api` example for 1.21.0 random posting times. The skill tells agents to hand over `permalink`.

## 0.4.1 (2026-11-02)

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
