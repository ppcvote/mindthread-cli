# mindthread-cli: the Threads scheduler built for AI agents

Write, schedule and publish Threads posts, work a publishing queue, review drafted replies and read insights from the shell. Commands support `--json` and stable exit codes, so Claude Code, Codex, OpenClaw or your own scripts can drive it. Posts go out through Meta's official Threads API.

```bash
mindthread post "Hello from my terminal" --at +2h --dry-run --json
```

[繁體中文說明在下方](#繁體中文)

## Three-minute start

**Preview a schedule without a key.** Use Node.js 18.17+ and npm. The preview runs locally, even if you have a live key configured.

```bash
npm install -g mindthread-cli
mindthread --version
mindthread post "Hello from my terminal" --at +2h --dry-run --json
```

Look for `dry_run: true`, `persisted: false` and `data.body.publish_at` (UTC, two hours from now). Nothing is sent. The preview checks CLI inputs. Account lookup, permissions and schedule conflicts require the API.

If your installed version lacks `post --dry-run`, run these commands from this checkout to try the current code.

```bash
npm install
npm run build
npm install -g .
mindthread post "Hello from my terminal" --at +2h --dry-run --json
```

**Try the API with a test key.** Sign up at [mindthread.tw](https://mindthread.tw), connect your Threads account, then create a key on the [API key page](https://mindthread.tw/login?next=/settings/developers).
A **test key** (`mt_test_…`) is the safe way to try the commands: reads show your real data, writes are simulated and nothing reaches Threads. Drafts from a test key are placeholder text such as `[TEST] Generated content #1`, not AI writing. Use a live key (`mt_live_…`) to see real drafts and to post; drafting publishes nothing.
Every plan includes API access (December 2026: free plan 50 calls a day per live key; test keys share a 500-a-day sandbox). Current limits: [mindthread.tw/developers](https://mindthread.tw/developers).

Replace the placeholder with your test key. In PowerShell use `$env:MINDTHREAD_API_KEY="mt_test_your_key"` for the export line.

```bash
export MINDTHREAD_API_KEY=mt_test_your_key
mindthread whoami --json
mindthread accounts --json
```

Prefer not to keep it in your shell? `mindthread auth login` asks for the key at a hidden prompt and saves it to `~/.mindthread/config.json` (owner-only permissions). `MINDTHREAD_API_KEY` always wins over the saved key.

Choose a handle from `data.accounts`. Confirm the text, account and time with the human before submitting. Replace `@yourbrand` with the chosen handle.

```bash
mindthread post "Hello from my terminal" --account "@yourbrand" --at +2h --json
mindthread schedules --account "@yourbrand" --json
```

A test write returns `test_mode: true` and `persisted: false`. Check the write response directly. The simulated post will be absent from `schedules`.

A new live key asks you first: with the Standard permission set (the default), `post` prints a confirmation link and exits with code 3, and MindThread schedules the post after you confirm (it appears in `schedules` then). On that page you can choose to always allow scheduling. Keys made before this default changed in late December 2026 keep the permissions they had.

With one connected account you can drop `--account`. With several, set `MINDTHREAD_ACCOUNT` to the chosen handle. For a one-off command use `npx mindthread-cli` in place of `mindthread`.

## For agents

- See [AGENTS.md](AGENTS.md) for CLI vs MCP and human confirmation. Add `--json` or set `MINDTHREAD_JSON=1`. Read the exit code and parse stdout. See [JSON output](docs/agent-setup.md#json-output) for local commands, errors and streaming.
- Exit codes:

  | Code | Meaning |
  |------|---------|
  | 0 | ok |
  | 1 | API, network or local error (read `error.code`) |
  | 2 | usage error (check `error.fix` and `--help`) |
  | 3 | waiting for the account owner to confirm (`approval_required`): give the human the link, do not resend |
  | 4 | missing or rejected API key |
  | 5 | rate limited (`retry_after_seconds` in the error; a daily limit resets at 00:00 Asia/Taipei, so stop until `reset_at`; every call counts, polls included) |

- For `post`, `thread publish` and `queue add`, use a unique `--idempotency-key` from the start. Check Threads and schedules after an uncertain result. Reuse the same key and exact arguments for a retry. Use a fixed timestamp because `+2h` changes on each run.
- Only pass `-` or `--file -` when supplying stdin. For unattended runs set `MINDTHREAD_API_KEY` instead of using the interactive `auth login` prompt.
- An [OpenClaw / ClawHub skill](skills/mindthread/SKILL.md) that teaches an agent this workflow ships with the package.
- Prefer MCP? The same API is an MCP server, and Claude Code needs no key for it: run `claude mcp add --transport http mindthread https://mindthread.tw/api/mcp`, then `/mcp` in Claude Code to sign in. Other apps: [mindthread-mcp](https://github.com/ppcvote/mindthread-mcp).
- Read `warnings[]` on writes and lists: `off_hours`, `stale_time_reference` and `changed_since_last_viewed` (the content changed since the owner or this key last saw it; the CLI prints the removed and added sentences). Show them to the human before releasing.
- Links to posts come from Threads (`permalink` on patrol items and executed approvals); never build a post URL from a media id.

## Connect it to your agent

| Client | Setup |
|--------|-------|
| Claude Code | `claude mcp add --transport http mindthread https://mindthread.tw/api/mcp`, then `/mcp` to sign in (no key); or the CLI plus the skill in `~/.claude/skills/mindthread/` |
| Cursor | `~/.cursor/mcp.json`: [examples/cursor-mcp.json](examples/cursor-mcp.json) (hosted) or [examples/cursor-mcp-stdio.json](examples/cursor-mcp-stdio.json) |
| OpenClaw | `npm install -g mindthread-cli`, then `npx clawhub@latest install mindthread --workdir ~/.openclaw/workspace`, and set `MINDTHREAD_API_KEY` |
| Claude Desktop | [examples/claude-desktop-config.json](examples/claude-desktop-config.json) |
| GitHub Actions | [examples/github-actions](examples/github-actions/): a week of posts in one Markdown file; the pull request previews them, the merge schedules them |

Step-by-step setup, a first test, and a table of common errors with what the agent should do: **[docs/agent-setup.md](docs/agent-setup.md)**.

## Research, plan and schedule in Claude

With MindThread API 1.22.0 the MCP server (hosted, or the separate stdio bridge `mindthread-mcp`) adds three tools: `get_top_posts` ranks the best posts of an account you connected (the Threads API only returns insights for the authorized user's own posts, so other people's accounts cannot be read), and `save_brand_doc` / `get_brand_doc` keep brand, content and content-map documents on MindThread (up to 50,000 characters each, last 20 versions kept). Paste one of the prompts below into Claude or ChatGPT after connecting MindThread; recipe D needs only the read permission, so start there if you do not want to allow writes yet. The tools are defined on the server, so no package update is needed.

在 Claude 裡直接研究、規劃、排程你的 Threads：把 MindThread MCP 接上 Claude 或 ChatGPT 之後，get_top_posts 會從你自己連結的帳號抓出互動最好的貼文（Threads 官方 API 只開放讀授權者本人的成效，讀不到別人的帳號），save_brand_doc 和 get_brand_doc 幫你把品牌文件、內容文件、內容地圖存在 MindThread（保留最近 20 版），generate_posts 照你的人設起草，schedule_text 或 add_library 排進發文時段。整理、規劃、起草、排程，都在同一段對話裡完成；每一步要不要存、要不要排，由你決定。

### 範本 A：整理我的最佳貼文

```text
請用 MindThread 幫我整理最佳貼文：
1. 先用 list_accounts 列出我的帳號，問我要整理哪一個。
2. 用 get_top_posts 抓這個帳號表現最好的 20 則貼文（metric 用 engagement；我說只看最近，就加 days: 90）。
3. 讀完這些貼文，整理成「內容文件」：
・核心觀點：反覆出現、互動又最好的 3 到 5 個主張，每個附 1 則原文當例子
・表達風格：句子長短、開頭方式、常用詞、語氣，哪些寫法互動特別好
・價值觀：讀者會因為什麼認同我、留下來
・資料範圍：寫明這份整理根據幾則貼文、成效是 MindThread 抓到的數字
4. 先給我看草稿，我說可以之後，用 save_brand_doc 存成 doc_id「content」，language 用 zh-TW。
不要編造貼文裡沒有的數字或經歷。
```

### 範本 B：品牌訪談

```text
請當我的品牌策略夥伴，用訪談的方式幫我寫品牌文件。一次只問一題，等我回答再問下一題；我答得太短，就追問一次。
1. 你幫助的是誰？他們現在卡在哪裡？
2. 你的故事：你是怎麼走到今天的？
3. 影響你最深的人或作品是什麼？
4. 你的內容支柱有哪些？你的獨特視角是什麼？
5. 你相信什麼？
6. 你反對什麼？
7. 為什麼是現在？
8. 你想帶受眾去哪裡？
9. 你寫作的規則與用語：哪些詞一定用、哪些絕對不用？
問完之後整理成品牌文件（Markdown，每題一節，盡量用我的原話，不要加我沒說過的事），先給我確認。
開始前先用 get_brand_doc 看 doc_id「brand」有沒有舊版；有的話存檔時帶上它的 version 當 base_version，沒有就帶 0。
確認後用 save_brand_doc 存成 doc_id「brand」。
```

### 範本 C：內容地圖

```text
請幫我做 Threads 內容地圖：
1. 用 get_brand_doc 讀 doc_id「brand」和「content」。缺哪一份就先告訴我，建議我先跑範本 A 或範本 B。
2. 依這兩份文件規劃：3 到 4 個內容支柱，每個支柱 5 到 7 個主題，每個主題 5 到 10 個創意，每個創意 4 到 5 個切角（例如故事、反直覺觀點、步驟、清單、常見錯誤），每個切角寫成一句話。
3. 用巢狀清單呈現，先給我確認，再用 save_brand_doc 存成 doc_id「content_map」。
4. 我挑出想先寫的創意後，用 list_accounts 確認帳號，用 generate_posts 起草（account_id 帶我的帳號，context 貼上相關的品牌文件段落）；給我看過以後，用 schedule_text 排程，或用 add_library 放進文案庫。
沒有我同意，不要發文、不要排程。
```

### 範本 D：先拉出最好的貼文，再起草（只需要讀取權限）

```text
用 MindThread 幫我做一份「內容文件」：
1. 用 list_accounts 列出我的帳號，我要整理的是 @你的帳號。
2. 用 get_top_posts 抓這個帳號互動最好的 20 則貼文（metric 用 engagement，limit 20）。
3. 讀完這 20 則，整理成一份文件，分四節：
・核心想法：反覆出現、互動又好的 3 到 5 個主張，每個附 1 則原文當例子
・語氣特徵：句子長短、開頭方式、常用詞、人稱，哪些寫法互動特別好
・世界觀：讀者會因為什麼認同這個帳號、願意追蹤
・資料範圍：根據幾則貼文、發文期間、成效數字是 MindThread 抓到的哪一天的
4. 不要編造貼文裡沒有的數字或經歷。這一步先不要存檔，直接給我看。

（看完文件之後，同一段對話接著貼）
根據上面這份內容文件，幫我起草 3 則新的 Threads 貼文：
・每則用不同的核心想法，照文件裡的語氣特徵寫
・每則 500 字以內，第一行就要讓人停下來
・不要重複舊貼文的句子，不要編造數字或經歷；需要數字的地方用【待補】標出來
・每則後面用一行說明你用了文件裡的哪一點
只給我看，不要發文、不要排程、不要存檔。
```

範本 D 跟範本 A 的差別：範本 A 整理完會用 save_brand_doc 存檔，金鑰要開「產生與編輯內容」；範本 D 只讀不寫，第二段直接起草，不發文、不排程、不存檔。

**金鑰怎麼設**：到「設定」的「API 金鑰」建立正式金鑰，按「修改權限與名稱」，打開「進階：逐項設定」，把「讀取資料」設成允許，其他九項設成不允許。不要用測試金鑰（mt_test_ 開頭）跑範本 D：測試金鑰呼叫 get_top_posts 會回三則沙盒示範貼文（data_source: mock）。

Recipe D in English, with its common mistakes: [docs/agent-setup.md](docs/agent-setup.md#recipe-d-pull-your-best-posts-first-then-draft-read-only).

## Commands

| Command | What it does |
|---------|--------------|
| `auth login\|status\|logout` | Save, inspect or remove the local key |
| `whoami` | Plan, key permissions, calls left today, connected accounts |
| `accounts` | Connected Threads accounts (`@handle` and id for `-a`) |
| `connect-link` | A link that connects another Threads account |
| `generate <topic> [-n 1-5] [-f formula]` | Drafts in the account's voice; publishes nothing |
| `post [text] --now \| --at <time> \| --best-time` | Publish now, at an ISO time with offset (or `+30m`, `+2h`, `+1d`), or at the next best slot. `--media <url>` (repeat for a carousel), `--video <url>`, `--topic-tag`, `--file`, `--dry-run` (local preview) |
| `thread generate <topic> [-n 2-10]` / `thread publish [parts...]` | Multi-part threads; a file can hold parts separated by `---` lines |
| `schedules [list] [-a]` / `schedules cancel <id>` | Scheduled posts |
| `queue list\|add\|approve\|archive\|rm\|edit` | The publishing queue: queued items publish at the account's own schedule times; drafts wait for approval |
| `insights [-a @handle\|all] [-p 7d]` | Posts, engagement, followers |
| `patrol status\|set\|pending\|approve\|reject\|log\|stats\|keywords` | Cloud patrol: keyword search on Threads with reply drafts you review; `keywords` asks AI for keyword ideas |
| `events [--since] [--types] [--follow]` | Event feed for agents without a webhook endpoint; `--follow` polls at an interval that fits your daily quota (every 30 min on the free plan) and pauses until midnight Asia/Taipei after a daily 429 |
| `webhooks list\|add\|rm` | HTTPS webhooks (`post.published`, `post.failed`, `reply.sent`, …) |
| `experiments list\|create\|get\|cancel` | A/B tests across content formulas |
| `settings get\|set` | Persona, schedule times, review before publish, content rules (`--dry-run` previews) |
| `usage` | This key's own usage and recent calls |
| `approval <id> [--remind]` | A request waiting for the owner |
| `formulas` | Content formulas (no key needed) |
| `api <METHOD> <path> [-d json] [-q k=v]` | Any endpoint of the [REST API](https://mindthread.tw/api/v1/openapi.json), like `gh api` |

`mindthread <command> --help` shows every option.

### Examples

Use a test key for these examples. Replace the handle and IDs with values from your account. Review the exact content, destination and timing with the human before sending or approving anything.

```bash
# Draft three posts, then queue the one you like for the account's next slot
mindthread generate "why small shops should post daily" -a "@yourbrand" -n 3
mindthread queue add "the draft you picked" -a "@yourbrand"

# A carousel at a fixed time
mindthread post "Before and after" -a "@yourbrand" --at 2027-03-01T20:00:00+08:00 --media https://example.com/before.jpg --media https://example.com/after.jpg --dry-run

# Separate posts with lines containing --- and keep them as drafts
printf 'Launch notes\n---\nWhat changed\n' | mindthread queue add - -a "@yourbrand" --draft

# Review replies that cloud patrol drafted. Set PENDING_ID to an approved item ID.
mindthread patrol pending -a "@yourbrand"
mindthread patrol approve "$PENDING_ID" --reply "Thanks, that is exactly why we built it."
# Or approve a batch: up to 50, within the account's daily cap; flagged drafts stay for one-by-one approval
mindthread patrol approve --all -a "@yourbrand"

# Watch what happens
mindthread events --follow --types post.published,post.failed --json

# Set ACCOUNT_ID to the ID from accounts. Endpoints without a dedicated command: random posting times that skip 17:00-18:00 (API 1.21.0)
mindthread api PATCH "/accounts/$ACCOUNT_ID/settings" -d '{"random_schedule":true,"random_per_day":3,"random_window":"09:00-22:00","random_exclude":["17:00-18:00"]}'
```

## Safety

- **Permissions per key**: each permission is `allow`, `ask` or `deny` (Settings → API keys). With `ask`, the command exits with code 3 and prints a confirmation link for the account owner; the server runs the request once they confirm.
- **Content rules in code**: length limits, banned phrases, no hashtags, only numbers from your fact list. With `enforce: block` the server refuses a post that breaks them.
- **Keys stay local**: the key is read from `MINDTHREAD_API_KEY` or the config file and sent only to the API URL: `https://mindthread.tw/api/v1` by default, or the host you set in `MINDTHREAD_API_URL` (or `apiUrl` in the config file). Output shows at most `mt_live_…abcd`.
- **Custom API URL rules**: the URL must be `https://` and must not contain a user name or password (refused with exit code 2); plain `http://` is refused (exit code 2, nothing is sent) unless the host is `localhost`, `127.0.0.1` or `::1`. When the host is not `mindthread.tw` or one of its subdomains, the CLI prints one line on stderr naming the host before it sends the key. Redirects are followed only within the same host (or between `https://` mindthread.tw hosts); a redirect to any other host stops with `cross_host_redirect` and the key is not sent there.
- **Official API only**: MindThread never asks for your Threads password.

## Configuration

| Variable | Meaning |
|----------|---------|
| `MINDTHREAD_API_KEY` | API key; overrides the saved key |
| `MINDTHREAD_ACCOUNT` | Default account (`@handle` or id) |
| `MINDTHREAD_JSON` | `1` = use JSON for commands |
| `MINDTHREAD_API_URL` | API base URL (default `https://mindthread.tw/api/v1`). The key is sent to this host. Must be `https://`, except `http://` to `localhost`, `127.0.0.1` or `::1`; see [Safety](#safety) |
| `MINDTHREAD_TIMEOUT_MS` | Request timeout (default 310000) |
| `MINDTHREAD_CONFIG_DIR` | Where `auth login` saves the key (default `~/.mindthread`) |

Requires Node.js 18.17 or newer.

## 繁體中文

`mindthread` 是給 AI agent 用的 Threads 排程器指令列工具：寫文、排程、發文（文字、單圖、輪播、影片）、管理發文佇列、審核雲端海巡的回覆草稿、看成效。指令支援 `--json` 輸出與固定的結束碼，Claude Code、Codex、OpenClaw 或你自己的腳本都能直接呼叫。全程走 Meta 官方 Threads API。

三分鐘上手。用 Node.js 18.17 以上版本，先在本機預覽排程，不用金鑰。

```bash
npm install -g mindthread-cli
mindthread --version
mindthread post "從終端機預覽排程" --at +2h --dry-run --json
```

看到 `dry_run: true` 和 `persisted: false` 就完成了。預計發文時間在 `data.body.publish_at`，以 UTC 顯示。這次預覽不會送出請求。若安裝的版本還沒有 `--dry-run`，請在這份原始碼的根目錄依序執行 `npm install`、`npm run build`、`npm install -g .`，再試一次。

想用測試金鑰試排程，請照以下步驟。

1. 到 [mindthread.tw](https://mindthread.tw) 註冊、連接 Threads 帳號，在[金鑰頁](https://mindthread.tw/login?next=/settings/developers)建立金鑰。先用測試金鑰（`mt_test_` 開頭）試指令：讀取是真資料，寫入只模擬、不會發到 Threads，產生的草稿是假文字（像 `[TEST] Generated content #1`）。想看真的草稿，請用正式金鑰（`mt_live_` 開頭）；只產生草稿不會發布。
2. 設定金鑰，查詢帳號。PowerShell 請用 `$env:MINDTHREAD_API_KEY="mt_test_你的金鑰"`。
   ```bash
   export MINDTHREAD_API_KEY=mt_test_你的金鑰
   mindthread whoami --json
   mindthread accounts --json
   ```
3. 把 `@你的帳號` 換成你剛查到的帳號，確認內容和時間後再送出。
   ```bash
   mindthread post "從終端機試排程" --account "@你的帳號" --at +2h --json
   mindthread schedules --account "@你的帳號" --json
   ```
   看到 `test_mode: true` 和 `persisted: false` 代表模擬成功。用測試金鑰排的貼文不會真的存下來，清單裡看不到；正式金鑰要等你按下確認後才會出現。

AI 助理送出前，請先讓你確認帳號、內容、媒體和時間。收到結束碼 3 時，把確認連結交給你，等你決定，別重送。

接到 agent：Claude Code 不用金鑰，執行 `claude mcp add --transport http mindthread https://mindthread.tw/api/mcp`，再到 Claude Code 裡打 `/mcp` 登入；Cursor 用 [examples/cursor-mcp.json](examples/cursor-mcp.json)；OpenClaw 先 `npm install -g mindthread-cli`，再 `npx clawhub@latest install mindthread --workdir ~/.openclaw/workspace`。完整步驟與常見錯誤怎麼處理見 [docs/agent-setup.md](docs/agent-setup.md)。

內容放在 GitHub 的話，可以把一週貼文寫在一份 Markdown：開 PR 時先列出會排哪幾篇，合併後自動排進 MindThread，重跑也不會重複排。範例見 [examples/github-actions](examples/github-actions/README.md#繁體中文)。

時間要帶時區（台灣是 `+08:00`），也可以寫 `+2h` 表示兩小時後。金鑰的每項權限可以設成「允許」「先問我」「拒絕」。新建的正式金鑰預設是「標準」，排程和立即發文都會先問你：指令印出確認連結並以結束碼 3 結束，帳號擁有者在 mindthread.tw 按下確認後才會執行。確認頁可以按「以後都允許」。2026 年 12 月下旬改成這個預設，在那之前建的金鑰維持原本的權限。

## License

MIT © Ultra Lab
