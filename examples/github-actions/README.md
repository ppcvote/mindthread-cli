# A week of Threads posts from one Markdown file

[繁體中文說明在下方](#繁體中文)

Write the week in one file, open a pull request, merge. The pull request shows which posts would be scheduled; the merge schedules them through MindThread. Each post goes in once, however often the workflow runs.

```markdown
---
account: yourbrand
timezone: Asia/Taipei
---

## 2027-03-01 09:00

We rewrote our onboarding this month.

## 2027-03-03 12:30
image: https://example.com/after.png
topic: product design

The second one shows only what you need on day one.
```

## Set it up

1. Copy three files into your repository:

   | From here | To |
   |-----------|-----|
   | [threads-week.yml](threads-week.yml) | `.github/workflows/threads-week.yml` (change `main` if your default branch has another name) |
   | [schedule-week.mjs](schedule-week.mjs) | `.github/scripts/schedule-week.mjs` |
   | [threads/2027-03-01.md](threads/2027-03-01.md) | `threads/`, with your account, dates and text. Replace the two `image:` lines or delete them |

2. Create a key on the [API key page](https://mindthread.tw/login?next=/settings/developers) and save it in the repository under Settings → Secrets and variables → Actions as `MINDTHREAD_API_KEY`. Start with a test key (`mt_test_…`): the run goes through, nothing is scheduled and nothing is recorded, so you can switch to a live key later.
3. Open a pull request that adds a file in `threads/`. The check prints the plan:

   ```text
   Dry run: nothing is sent.
   threads/2027-03-01.md
     → 2027-03-01 09:00 Asia/Taipei  @yourbrand  "We rewrote our onboarding this month." (152 characters)
     → 2027-03-03 12:30 Asia/Taipei  @yourbrand  "Before and after, same screen. The second one show…" (82 characters, 2 image(s), topic product design)
     → 2027-03-05 21:00 Asia/Taipei  @yourbrand  "週五問一題：你最近刪掉哪個功能，結果沒有人來問？" (24 characters)
   3 post(s) would be scheduled.
   ```

   The same preview on your computer: `node .github/scripts/schedule-week.mjs threads`. It needs no key. From this repository's root, run `node examples/github-actions/schedule-week.mjs examples/github-actions/threads`. If Git cannot read the record, expect a warning and check existing schedules before proceeding.
4. Get human confirmation for every account, post, attachment and time before merging. With a test key, expect `accepted (test key: simulated, nothing was scheduled)`.

**New live keys ask you before scheduling.** The run then prints one link per post, and nothing is scheduled until you confirm. A link lasts 24 hours; if it expires, press "Run workflow" to get a new one. On the confirmation page you can always allow scheduling, which suits this setup. While a key still asks, at most 10 posts can wait at once.

## The file

- One post per `## YYYY-MM-DD HH:MM` heading, in the time zone at the top. Text above the first heading is for you and is not posted.
- `image:` (repeat for a carousel, up to 10), `video:` and `topic:` go right under the heading. Media must be public `https://` addresses.
- Text is posted as written. Threads does not format Markdown. Over 500 characters becomes a thread.
- Posts on one account need 10 minutes between them, and at least 35 minutes from the time the workflow runs. A post that is too late, or that you did not confirm in time, is not sent. The run turns red once to tell you.
- Two upcoming posts on one account cannot have the same text.
- A mistake in any file stops the run before anything is sent, with the file and line.

## Changing a week that is already scheduled

Merging an edited post does not change the scheduled one. The run stops at that post, keeps the old version and prints the command to cancel it (`mindthread schedules cancel <id>`). Cancel it, press "Run workflow", and the new version is scheduled. The same goes for a post you moved. A post you delete from the file stays scheduled until you cancel it.

A post you cancel in MindThread without touching the file stays cancelled.

Still blocked after you cancelled? MindThread lists only your latest 100 posts, so the script may not see an older one. Open `scheduled.json` on the branch `mindthread-scheduled`, change that post's `"state"` to `"cancelled"`, and run the workflow again.

## How it avoids posting twice

The workflow keeps `scheduled.json` on a branch called `mindthread-scheduled`. It writes a post there and pushes before it sends that post, and it sends an idempotency key along. If the branch cannot be pushed, nothing is sent; if a branch rule blocks it, allow that one branch. Do not delete the branch while posts are waiting to go out.

If a run ends without a clear answer, run it again within 23 hours: MindThread recognises the key and returns the first result. After that the script no longer guesses and asks you to check.

## The key

The workflow reads it from GitHub Secrets, only in the step that schedules, and the script removes it from everything it prints. The pull request preview does not use it, and pull requests from forks cannot read it.

Anyone with write access to the repository can use its secrets by editing a workflow on any branch. If that is too open for you, keep the key in an [environment](https://docs.github.com/actions/deployment/targeting-different-environments/using-environments-for-deployment) limited to your default branch and add `environment: <name>` to the `schedule` job.

In a public repository, your posts are readable before they go out.

---

## 繁體中文

把一週的貼文寫在一份 Markdown，開 PR、合併，就會排進 MindThread。開 PR 時先列出會排哪幾篇，不會送出任何東西；合併後才真的排。流程重跑幾次，同一篇都只會排一次。

### 設定

1. 把三個檔案複製到你的 repo：
   - [threads-week.yml](threads-week.yml) 放到 `.github/workflows/`（預設分支不叫 `main` 的話，改一下裡面的名字）
   - [schedule-week.mjs](schedule-week.mjs) 放到 `.github/scripts/`
   - [threads/2027-03-01.md](threads/2027-03-01.md) 放到 `threads/`，換成你的帳號、日期和內容，兩行 `image:` 換成你的圖或刪掉
2. 在[金鑰頁](https://mindthread.tw/login?next=/settings/developers)建立金鑰，存到 repo 的 Settings → Secrets and variables → Actions，名稱用 `MINDTHREAD_API_KEY`。先用測試金鑰（`mt_test_` 開頭）走一遍：流程會跑完，但不會排任何貼文，也不留紀錄，之後換成正式金鑰就能直接用。
3. 開一個 PR，在 `threads/` 新增一份檔案，檢查結果裡會列出要排的貼文。在自己電腦上也能先看，不用金鑰：`node .github/scripts/schedule-week.mjs threads`。在這份原始碼的根目錄可直接執行 `node examples/github-actions/schedule-week.mjs examples/github-actions/threads`。如果 Git 讀不到紀錄，請先核對已排程的貼文。
4. 合併前，請你逐篇確認帳號、內容、附件和時間。用測試金鑰時，流程會印出 `accepted (test key: simulated, nothing was scheduled)`。

**新建的正式金鑰，排程前會先問你。** 這時每篇會印出一條確認連結，你按下確認才會排進去。連結 24 小時內有效，過期就到 Actions 頁按「Run workflow」重新取得。確認頁可以選「以後都允許」，用這個流程的話建議打開。還沒打開之前，同時最多 10 篇等你確認。

### 檔案怎麼寫

- 每篇用 `## 年-月-日 時:分` 開頭，時間照檔案最上面寫的時區。最上方的 `##` 標題之前的字是給你自己看的，不會發出去。
- `image:`（可以寫很多行變成輪播，最多 10 張）、`video:`、`topic:`（主題標籤）寫在標題正下方。圖片和影片要用公開的 `https://` 網址。
- 內文照原樣發出，Threads 不會轉換 Markdown 格式。超過 500 字會變成串文。
- 同一個帳號的貼文至少隔 10 分鐘，而且要比流程執行的時間晚 35 分鐘以上。來不及排的、沒在時間前確認的都不會送出，流程會亮一次紅燈告訴你。
- 同一個帳號還沒發出的貼文，內文不能有兩篇一模一樣。
- 任何一份檔案寫錯，整批都不送，並告訴你錯在哪個檔案第幾行。

### 已經排進去的要怎麼改

改了檔案再合併，不會動到已經排好的那篇。流程會停在那一篇，保留舊版，並印出取消的指令（`mindthread schedules cancel <id>`）。取消之後按「Run workflow」，新版就會排進去。改時間也一樣。從檔案刪掉的貼文，要到 MindThread 取消才不會發出。

你在 MindThread 取消、檔案沒動的貼文，不會被重新排進去。

取消了還是被擋住？MindThread 只列出你最近的 100 篇，比較早排的可能查不到。打開 `mindthread-scheduled` 分支的 `scheduled.json`，把那一篇的 `"state"` 改成 `"cancelled"`，再跑一次流程。

### 為什麼不會重複排

流程把排過的貼文記在 `mindthread-scheduled` 這個分支的 `scheduled.json`。每篇都先記下來、推上分支，才送出，並附上防重複的識別碼。分支推不上去就不送；如果是分支保護規則擋住，請放行這一個分支。還有貼文沒發出之前，不要刪掉這個分支。

如果某次執行沒有得到明確結果，23 小時內再跑一次就好，MindThread 認得同一個識別碼，會回第一次的結果。超過時間，程式不會自己猜，會請你到 MindThread 確認。

### 金鑰

金鑰只從 GitHub Secrets 讀，只在排程那一步使用，印出來的內容也會先把金鑰去掉。PR 的預覽用不到金鑰，從 fork 開的 PR 也讀不到。

有 repo 寫入權限的人，在任何分支改 workflow 都能用到裡面的 secrets。想管得更嚴，可以把金鑰放進只限預設分支使用的 [environment](https://docs.github.com/actions/deployment/targeting-different-environments/using-environments-for-deployment)，再在 `schedule` 那個 job 加上 `environment: <名稱>`。

公開的 repo，貼文在發出之前別人就看得到。
