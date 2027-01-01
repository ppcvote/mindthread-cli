# MindThread for assistants

Run `npx -y mindthread-cli init` with a user present. Preview changes with `--dry-run`. For scripts, use `mindthread init --yes --clients cursor,codex --json`. Choose the requested clients from the [setup options](README.md#setup-options). Use `none` for CLI access alone.

Show the user the verification URL and code from stderr. Let them approve in their browser. Keep credentials out of chat, command arguments, assistant settings and logs. If device sign-in is unavailable, let the user paste a key into the hidden terminal prompt or use a secret store for `MINDTHREAD_API_KEY`.

Read the JSON result from stdout. Setup checks `list_formulas` without a key and `get_me` with one. Show the plan and accounts. If none are connected, share the connection link. Restart the selected assistants. Use `mindthread doctor --json` to diagnose a failure.

Start with a draft. Get the user's approval before scheduling or publishing. For exit code 3, share the confirmation link and check the existing request instead of sending it again. For exit code 5, wait until the indicated reset or retry time.

Only run `mindthread logout` when the user wants to revoke the saved connection everywhere. The environment variable is separate.
