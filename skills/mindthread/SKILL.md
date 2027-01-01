---
name: mindthread
description: Schedule, publish and manage Threads (threads.net) posts through MindThread. Draft posts in the account's voice, publish now or at a set time, queue posts, review cloud-patrol reply drafts, and read views and engagement. Use when the user asks to post, schedule, queue or analyze Threads content, or to review replies waiting for approval.
version: 0.5.1
metadata:
  openclaw:
    requires:
      env:
        - MINDTHREAD_API_KEY
      bins:
        - mindthread
    primaryEnv: MINDTHREAD_API_KEY
    envVars:
      - name: MINDTHREAD_API_KEY
        required: true
        description: MindThread API key from https://mindthread.tw/login?next=/settings/developers. mt_test_ keys are a free sandbox where writes are simulated and drafts are placeholder text; mt_live_ keys act for real.
      - name: MINDTHREAD_ACCOUNT
        required: false
        description: Default Threads account as @handle or account id, used when -a is omitted.
    install:
      - kind: node
        package: mindthread-cli
        bins: [mindthread]
    emoji: "🧵"
    homepage: https://github.com/ppcvote/mindthread-cli
---

# MindThread: Threads scheduling for agents

MindThread publishes to Threads through Meta's official API. The `mindthread` CLI wraps its REST API. Always add `--json` when you need to read a result. For a local preview without a key, use `mindthread post "Launch notes" --at +2h --dry-run --json`. Check `dry_run: true` and `persisted: false`.

## Setup check

```bash
mindthread whoami --json      # plan, key permissions, calls left today, connected accounts
mindthread accounts --json    # pick the account: use threads_username (@handle) or id with -a
```

If the command exits with code 4, the key is missing or rejected: ask the user to create one at https://mindthread.tw/login?next=/settings/developers and set `MINDTHREAD_API_KEY`. Do not try other keys.

Read two things in the `whoami` answer before you start:

- `data.key.kind`: with a `test` key, writes are simulated and drafts are placeholder text (`[TEST] Generated content #1 …`). Never show those as real drafts: tell the user it is a sandbox, and that real drafts need a live key. Drafting with a live key publishes nothing.
- `data.key.scopes`: each permission is `allow`, `ask` or `deny`. New live keys default to `ask` for `content:schedule` as well as `content:publish_now`, so scheduling and queueing (steps 3 and 4) usually stop with exit code 3 until the owner confirms. That is normal, not a failure. Tell the user before you schedule, and mention that the confirmation page lets them always allow it.

## Core workflow

1. **Draft** (publishes nothing): `mindthread generate "<topic>" -a "@handle" -n 3 --json`
2. **Show the drafts to the user** and get explicit confirmation of the account, exact text, media and time before posting, scheduling, queueing or sending replies. Ask again after any change.
3. **Publish or schedule** exactly one of:
   - now: `mindthread post "<text>" -a "@handle" --now --json`
   - at a time: `mindthread post "<text>" -a "@handle" --at 2027-03-01T09:00:00+08:00 --json` (always include the UTC offset. Use an absolute time: `+2h` is recalculated on every run, so running the command again is a new request and can create a second approval. Keep posts on one account at least 10 minutes apart)
   - best slot: `mindthread post "<text>" -a "@handle" --best-time --json` (text only, 500 chars max)
   - images: add `--media <https url>` (repeat for a carousel of 2-10); video: `--video <https url>`. URLs must be public https.
   - long text: put it in a file and use `--file post.txt`; over 500 chars becomes a thread automatically.
4. **Or queue it** to publish at the account's own time slots: `mindthread queue add "<text>" -a "@handle" --json` (`--draft` keeps it for approval and does not ask the owner).
5. **Verify** from the response of the write itself (`status`, `threads_post_id`). For a scheduled post also run `mindthread schedules -a "@handle" --json`; for a queued one, `mindthread queue list -a "@handle" --json`. A post published with `--now`, a request waiting for approval (exit code 3) and a test-key write do not show in these lists. That is not a failure: never send again because a list is empty.

Pass `--idempotency-key <unique-id>` on every `post`, `thread publish` and `queue add`, from the first attempt, and reuse it with exactly the same arguments if you retry. After `network_error` or `idempotency_result_unknown` the post may already exist: tell the user to check Threads, and do not send it with a new key.

## Exit codes and what to do

| Code | Meaning | Do this |
|------|---------|---------|
| 0 | ok | read the JSON |
| 2 | usage error | fix the command; nothing was sent |
| 3 | waiting for the owner (`approval_required`) | give the user the `human_url` from the error, **do not resend**; check later with `mindthread approval <id> --json` |
| 4 | missing or rejected key | ask the user for a valid key |
| 5 | rate limited | wait `retry_after_seconds`; a daily limit (`window: daily`) resets at 00:00 Asia/Taipei, so stop until `reset_at`; do not loop. Every call counts, polls included: on the free plan (50/day) poll `events` every 30 min or slower, or use `webhooks add` |
| 1 | other error | read `error.code` and `error.message`; for `insufficient_scope` tell the user the `fix` text; for `content_rules_violated` rewrite the text to satisfy the listed rules; other codes are below |

Codes that come back as exit 1 and should not be retried in a loop:

- `schedule_too_dense`: another post is less than 10 minutes away (`nearest_publish_at`). Pick another time.
- `daily_api_cap_reached`: the account reached 150 posts in 24 hours. Wait until `reset_at`. This is about posts, not API calls.
- `duplicate_publish`: the same text went out on this account within the last hour, an identical request is still running, or an earlier attempt got no clear answer from Threads (`duplicate_of.status: unknown`, so the user should check Threads). Tell the user; never work around it.
- `account_paused`, `globally_paused`, `plan_frozen`: the owner has to act in the web app. `account_unavailable`: the message says whether the owner must reconnect the account or it has to wait for a block to clear. Pass the message on.

A scheduled post with status `held` goes out later by itself; do not schedule it again.

## Replies (cloud patrol)

```bash
mindthread patrol pending -a "@handle" --json          # drafted replies waiting for review
mindthread patrol approve <id> --json                # send as drafted
mindthread patrol approve <id> --reply "<edited>"    # send an edited reply
mindthread patrol approve <id> <id> ... --json       # batch: up to 50 ids
mindthread patrol approve --all -a "@handle" --json    # batch: the account's pending drafts, oldest first, up to 50
mindthread patrol reject <id> --json                 # never send
mindthread patrol keywords -a "@handle" --json         # AI keyword suggestions (one AI call; once per 24 h)
```

Each item has the post text, `post_author`, `posted_at` and `permalink` (the post on Threads): give the user the link so they can read the thread before deciding. Show each draft to the user and wait for confirmation before approving. A batch sends at most the account's `left_today` (daily cap minus replies already sent today); the rest stay pending with `daily_cap`. Drafts with `needs_individual` (political, self-harm, personal data, promotion, or flagged when drafted) are never batch-approved: show the user each one and approve it by its own id only if they say so. New live keys set `patrol:reply_send` to ask: batch approve then fails with `approval_not_supported`, and approving one id exits with code 3 until the owner confirms. Batch approve works only when it is set to allow. Turning patrol on can require the owner's confirmation; that is expected.

## Results

```bash
mindthread insights -a "@handle" -p 7d --json   # posts in the period; total_views is lifetime, not per period
mindthread patrol stats -a "@handle" --json     # views and likes earned by patrol replies
mindthread events --since <iso> --json        # post.published, post.failed, reply.sent, approval.decided …
mindthread api GET /accounts/<account_id>/top-posts -q metric=engagement -q limit=20 --json   # the account's best posts; read them before drafting
mindthread api GET /brand-docs/brand --json   # saved brand document, if there is one; use it for voice and facts
```

With a test key, `top-posts` returns three sample posts (`data_source: mock`) and brand documents are a separate sandbox copy.

## Rules

- Get human confirmation before any action that can publish, including unattended scheduling and reply automation.
- Never invent numbers or claims in posts; if the account has content rules with `facts`, only those numbers are allowed.
- Do not retry a request that returned `approval_required`; the server runs it once the owner confirms. When `mindthread approval <id> --json` shows `status: executed`, `result.permalink` is the published post on Threads; use that link as given, never build one from an id. If it ends as anything else (`failed`, `denied`, `expired`, `cancelled`), stop and ask the user.
- Read `warnings[]` in every response (they never block). `off_hours` and `stale_time_reference` question the time or a word like "yesterday"; `changed_since_last_viewed` means the text, media or time changed since the user last looked at it (or since you last read it): show the user the removed and added sentences before releasing it. Editing a draft is not the user seeing it.
- Anything not covered here: `mindthread api GET /openapi.json` lists every endpoint; call one with `mindthread api <METHOD> <path> -d '<json>'`.
