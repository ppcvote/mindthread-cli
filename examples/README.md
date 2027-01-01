# Examples

| File | Setup | Expected result |
|------|-------|-----------------|
| [claude-code.sh](claude-code.sh) | Run `sh examples/claude-code.sh` from the repo root for hosted MCP. | Claude Code registers `mindthread`. Open `/mcp` to sign in. The key and stdio alternatives require a test key. |
| [claude-desktop-config.json](claude-desktop-config.json) | Add the entry to `claude_desktop_config.json` and restart Claude Desktop. | The `mindthread` server starts through `npx`. Ask it to list accounts to see connected handles. |
| [cursor-mcp.json](cursor-mcp.json) | Add the hosted entry to your user MCP settings. | Cursor shows `mindthread` tools. `list_accounts` returns the connected accounts. |
| [cursor-mcp-stdio.json](cursor-mcp-stdio.json) | Use the local bridge in Cursor. | Cursor starts `npx -y mindthread-mcp` and exposes the same tools. |
| [openclaw.env.example](openclaw.env.example) | Set the variables for OpenClaw and install the skill. | `mindthread accounts --json` returns `ok: true` and `data.accounts`. An empty array means you need to connect an account. |
| [github-actions/threads-week.yml](github-actions/threads-week.yml) | Open a PR with a change under `threads/`. | The preview job lists the posts. With a test key the scheduling job reports simulated writes. |
| [github-actions/schedule-week.mjs](github-actions/schedule-week.mjs) and [sample week](github-actions/threads/2027-03-01.md) | Run `node examples/github-actions/schedule-week.mjs examples/github-actions/threads` from the repo root. | The sample prints three time slots in Asia/Taipei, ending with `3 post(s) would be scheduled.` See [the full preview](github-actions/README.md#set-it-up). |

Walkthrough and error table: [docs/agent-setup.md](../docs/agent-setup.md). Replace `mt_test_your_key` with your key; keep real keys out of files you commit.

If the preview cannot read the Git record, it prints a warning and may include already scheduled posts. Before any live write, get human confirmation for the account, text, media and timing.
