# google-tasks-mcp-server

[![npm](https://img.shields.io/npm/v/@girmmy/google-tasks-mcp-server)](https://www.npmjs.com/package/@girmmy/google-tasks-mcp-server)
[![CI](https://github.com/girmmy/google-tasks-mcp-server/actions/workflows/ci.yml/badge.svg)](https://github.com/girmmy/google-tasks-mcp-server/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/girmmy/google-tasks-mcp-server)

An [MCP](https://modelcontextprotocol.io) server for [Google Tasks](https://tasks.google.com). Gives any MCP client (Claude Desktop, Claude Code, Codex, Cursor, etc.) full read/write access to your task lists and tasks: list, create, update, complete, delete, and move them, with real due dates.

There's no official Google Tasks MCP server, so this covers that. Full CRUD, OAuth installed-app auth flow (your credentials never leave your machine), TypeScript throughout.

## Tools

**Task lists**
- `google_tasks_list_tasklists` list all task lists
- `google_tasks_get_tasklist` get one task list
- `google_tasks_create_tasklist` create a new task list
- `google_tasks_update_tasklist` rename a task list
- `google_tasks_delete_tasklist` delete a task list and all its tasks

**Tasks**
- `google_tasks_list_tasks` list tasks in a list, with due-date/updated filters and pagination
- `google_tasks_get_task` get one task
- `google_tasks_create_task` create a task (optionally as a subtask, optionally positioned)
- `google_tasks_update_task` update title/notes/due date/status
- `google_tasks_complete_task` / `google_tasks_reopen_task` mark done / not done
- `google_tasks_delete_task` delete a task
- `google_tasks_move_task` reorder, re-parent, or move a task to a different list
- `google_tasks_clear_completed_tasks` clear all completed tasks from a list

Every tool supports `response_format: "markdown" | "json"`.

## Calendar reminders (`due_datetime`)

Google Tasks has no notification mechanism: its `due` field is date-only and there is no reminders field. To get real alerts, `google_tasks_create_task` and `google_tasks_update_task` accept a **`due_datetime`** (full RFC 3339 timestamp with offset, e.g. `2026-12-02T20:00:00-05:00`). When it's set, the server creates a linked Google Calendar event and lets Calendar do the notifying:

- Event title is `[DUE] <task title>`, starting at `due_datetime` (5 minutes long by default; set `GOOGLE_TASKS_REMINDER_EVENT_MINUTES=0` for zero-duration).
- Default reminders are disabled; popups fire 24h, 12h, and 4h before (configurable, see below).
- If `due` isn't given, the task's date-only `due` is derived from `due_datetime`.
- **Link:** the task ID is stored on the event as a private extended property (`gtasksTaskId`), so there's no sidecar file; events are found again with a filtered `events.list`.
- **Idempotent:** updating a task that already has an event patches that event instead of creating another. Changing a task's title/notes also updates the event.
- **Cleanup:** completing a task (`google_tasks_complete_task`, or `update_task` with `status: "completed"`), deleting it, or passing `due_datetime: null` deletes the event. Reopening a task doesn't recreate it; call `update_task` with `due_datetime` again.
- **Failures never fail the task.** If the Calendar write fails, the task is still created/updated, the error is logged to stderr, and the tool result includes a `reminder.warning`.

Not covered: deleting a whole task list, or `clear_completed_tasks` on tasks whose events weren't removed earlier, leaves their reminder events behind.

### Upgrading: re-authorize once

Reminders need the `https://www.googleapis.com/auth/calendar.events` scope, which tokens issued by earlier versions don't have. After upgrading:

1. Enable the **Google Calendar API** in your Cloud project (APIs & Services → Library).
2. Re-run `google-tasks-mcp-auth` (or `npm run auth`) once. The consent screen will now ask for Calendar access too. The server picks up the new token without a restart.

Until you do, task operations keep working; only reminder creation fails (with a warning telling you to re-authorize). If you never use `due_datetime`, no Calendar calls are made.

## Quick start

From npm:

```bash
npm install -g @girmmy/google-tasks-mcp-server
```

Or don't install it at all and let your MCP client run it via `npx` (see [step 4](#4-run-it)).

Or from source:

```bash
git clone https://github.com/girmmy/google-tasks-mcp-server.git
cd google-tasks-mcp-server
npm install
npm run build
```

Either way, follow Setup below to create your own Google OAuth credentials and authorize. There's no shared or hosted version of this, it talks directly to your own Google account.

## Setup

### 1. Create a Google Cloud OAuth client

Each user needs their own OAuth client. It's not something that can be shared, since anyone using your client secret could impersonate your app (though they'd still need each individual user's own consent).

1. Go to the [Google Cloud Console](https://console.cloud.google.com/), create (or pick) a project.
2. APIs & Services → Library → enable the Google Tasks API.
3. APIs & Services → OAuth consent screen (Google now calls this "Google Auth Platform"):
   - User type: External is fine for personal use.
   - Fill in app name and your email for support/contact.
   - Under Audience → Test users, add your own Google account. While the app is in "Testing" status only listed test users can authorize it, which is fine for running this yourself.
4. Clients → Create Client → Application type Desktop app. Create it.
5. Grab the client ID and client secret, either via "Download JSON" right after creation or from the client's detail page later. Google's console won't show a secret's plaintext again once you navigate away, only download or regenerate it, so if you lose it just add a new secret instead of hunting for the old one.
6. Save that file. By default this server looks for it at:
   `~/.config/google-tasks-mcp-server/client_secret.json`
   (override the path with the `GOOGLE_TASKS_CLIENT_SECRET` env var, useful if you'd rather keep it inside the project directory, e.g. `./credentials/client_secret.json`. `credentials/` is already gitignored.)

The file should look like:

```json
{
  "installed": {
    "client_id": "YOUR_CLIENT_ID.apps.googleusercontent.com",
    "client_secret": "YOUR_CLIENT_SECRET",
    "auth_uri": "https://accounts.google.com/o/oauth2/auth",
    "token_uri": "https://oauth2.googleapis.com/token",
    "redirect_uris": ["http://localhost"]
  }
}
```

### 2. Install

From npm (nothing to build):

```bash
npm install -g @girmmy/google-tasks-mcp-server
```

From source:

```bash
npm install
npm run build
```

### 3. Authorize (one-time)

If you installed from npm:

```bash
google-tasks-mcp-auth
# or without installing anything:
npx -y -p @girmmy/google-tasks-mcp-server google-tasks-mcp-auth
```

From source:

```bash
npm run auth
# or, if your client secret lives at a custom path:
GOOGLE_TASKS_CLIENT_SECRET=./credentials/client_secret.json npm run auth
```

This prints a Google consent URL and tries to open it in your default browser. Sign in, grant access, and it redirects back to a short-lived local server on `http://localhost:53682`. The token gets cached to `~/.config/google-tasks-mcp-server/token.json` (override with `GOOGLE_TASKS_TOKEN_PATH`) and refreshed automatically from then on, so you shouldn't need to run this again unless you revoke access.

Run this on the same machine and in the same regular terminal you'll actually use day to day. See Troubleshooting below if you're running it from a container, VM, or sandboxed shell where `localhost` doesn't map back to your browser.

### 4. Run it

```bash
npm start
```

Or wire it into an MCP client. For Claude Desktop / Claude Code, add to your MCP config (usually `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS).

Using npm, with your client secret at the default `~/.config/...` path, this is the whole config:

```json
{
  "mcpServers": {
    "google-tasks": {
      "command": "npx",
      "args": ["-y", "@girmmy/google-tasks-mcp-server"]
    }
  }
}
```

Or pointing at a source checkout:

```json
{
  "mcpServers": {
    "google-tasks": {
      "command": "node",
      "args": ["/absolute/path/to/google-tasks-mcp-server/dist/index.js"],
      "env": {
        "GOOGLE_TASKS_CLIENT_SECRET": "/absolute/path/to/google-tasks-mcp-server/credentials/client_secret.json"
      }
    }
  }
}
```

Omit the `env` block if you saved your client secret at the default `~/.config/...` path. Fully quit and reopen your MCP client afterward.

### Codex

Codex uses TOML rather than JSON. Add this to `~/.codex/config.toml`:

```toml
[mcp_servers.google-tasks]
command = "npx"
args = ["-y", "@girmmy/google-tasks-mcp-server"]
startup_timeout_sec = 60
```

Or let the CLI write it for you:

```bash
codex mcp add google-tasks -- npx -y @girmmy/google-tasks-mcp-server
```

Raise `startup_timeout_sec` if the first launch times out. A cold `npx` downloads the
package before the server can answer `initialize`, and Codex's default allowance is short
enough that this sometimes trips on the first run only.

If your client secret isn't at the default path, add:

```toml
[mcp_servers.google-tasks.env]
GOOGLE_TASKS_CLIENT_SECRET = "/absolute/path/to/client_secret.json"
```

Check it registered with `codex mcp list`. Authorization is the same one-time
`google-tasks-mcp-auth` step as everywhere else — run it in a normal terminal, not inside
Codex, since it needs to open a browser and catch a loopback redirect.

## Environment variables

| Variable | Default | Purpose |
|---|---|---|
| `GOOGLE_TASKS_CLIENT_SECRET` | `~/.config/google-tasks-mcp-server/client_secret.json` | Path to the downloaded OAuth client JSON |
| `GOOGLE_TASKS_TOKEN_PATH` | `~/.config/google-tasks-mcp-server/token.json` | Path where the cached OAuth token is stored |
| `GOOGLE_TASKS_OAUTH_PORT` | `53682` | Loopback port used only during `npm run auth` |
| `GOOGLE_TASKS_CALENDAR_ID` | `primary` | Calendar that reminder events are written to (use the calendar's ID from Calendar settings → Integrate calendar, e.g. for a "School & Classes" calendar) |
| `GOOGLE_TASKS_REMINDER_MINUTES` | `1440,720,240` | Comma-separated popup offsets in minutes before due time (max 5) |
| `GOOGLE_TASKS_REMINDER_EVENT_MINUTES` | `5` | Reminder event length in minutes (`0` = zero-duration) |

## Security notes

- The client secret and cached token are plain files on disk (mode `0600` for the token). Never commit them (`.gitignore` already excludes `client_secret*.json`, `token.json`, `credentials/`).
- The server requests the full `https://www.googleapis.com/auth/tasks` scope (read/write) plus `https://www.googleapis.com/auth/calendar.events` (used only for reminder events). For read-only Tasks access, edit `TASKS_SCOPE` in `src/constants.ts` to `.../auth/tasks.readonly` before running `npm run auth`. Write tools will then fail with a 403 from Google, which is expected. If you don't want Calendar access at all, remove `CALENDAR_EVENTS_SCOPE` from `OAUTH_SCOPES` in the same file; `due_datetime` reminders will then just report a warning.
- Tool annotations mark deletion/clear operations as `destructiveHint: true` so MCP clients can warn or gate on them.
- Nothing here talks to any server but Google's own APIs and, during `npm run auth`, a local loopback listener. No third-party backend involved.

## Troubleshooting

**`npm run auth` opens a URL, I click Allow, and it just hangs.**
The process running `npm run auth` isn't on the same machine/network as the browser you're clicking Allow in. Common if you're running the server inside a container, remote dev environment, or sandboxed shell that isolates `localhost`. Fix: run `npm run auth` directly in a normal local terminal on the machine whose browser you're using.

**`Error [TransformError] ... You installed esbuild for another platform`**
Your `node_modules` was installed on a different OS/architecture than you're running on now, e.g. copied from a Docker container or a different machine. Fix: `rm -rf node_modules package-lock.json && npm install`.

**`Authorization failed: invalid_client`**
Your `client_secret.json` has the wrong client secret in it, usually from copy-pasting it by hand instead of downloading it directly. Go back to Google Cloud Console, add a fresh client secret, download or copy it directly, and update your `client_secret.json`.

**Server exits immediately with "No cached Google Tasks token found"**
You haven't authorized yet, or the flow didn't finish. Run `google-tasks-mcp-auth` (npm install) or `npm run auth` (source checkout) before starting the server.

## Development

```bash
npm run dev     # run directly from TypeScript with auto-reload
npm run build   # type-check and compile to dist/
```

Test with the [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npx @modelcontextprotocol/inspector node dist/index.js
```

## Contributing

Issues and PRs welcome. This covers the full Tasks API surface but hasn't been tested across every edge case, so if you hit a bug or want a feature, open an issue.

## License

MIT, see [LICENSE](LICENSE).
