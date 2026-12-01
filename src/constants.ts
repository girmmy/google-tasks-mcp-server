import os from "node:os";
import path from "node:path";

/** Max characters returned in a single tool response before truncation kicks in. */
export const CHARACTER_LIMIT = 25000;

/** Default page size for list operations when the caller doesn't specify one. */
export const DEFAULT_PAGE_SIZE = 20;

/** Google Tasks API allows up to 100 results per page. */
export const MAX_PAGE_SIZE = 100;

/** OAuth scope required for full read/write access to Google Tasks. */
export const TASKS_SCOPE = "https://www.googleapis.com/auth/tasks";

/** OAuth scope for creating/updating/deleting the Calendar events used as task reminders. */
export const CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events";

/** Every scope the server requests during `npm run auth`. */
export const OAUTH_SCOPES = [TASKS_SCOPE, CALENDAR_EVENTS_SCOPE];

/** Calendar that reminder events are written to. Use a calendar ID (e.g. the
 * `...@group.calendar.google.com` ID from Calendar settings), or "primary". */
export const REMINDER_CALENDAR_ID = process.env.GOOGLE_TASKS_CALENDAR_ID?.trim() || "primary";

/** Popup reminder offsets, in minutes before the due time (default 24h / 12h / 4h). */
export const REMINDER_MINUTES: number[] = (() => {
  const parsed = (process.env.GOOGLE_TASKS_REMINDER_MINUTES ?? "1440,720,240")
    .split(",")
    .map((s) => parseInt(s.trim(), 10))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 40320);
  return parsed.length ? parsed.slice(0, 5) : [1440, 720, 240]; // Calendar allows at most 5 overrides
})();

/** Length of the reminder event in minutes (0 = zero-duration event at the due time). */
export const REMINDER_EVENT_MINUTES = Math.max(
  0,
  parseInt(process.env.GOOGLE_TASKS_REMINDER_EVENT_MINUTES ?? "5", 10) || 0
);

/** Default directory where OAuth credentials are cached, overridable via env. */
const DEFAULT_CONFIG_DIR = path.join(os.homedir(), ".config", "google-tasks-mcp-server");

/** Path to the installed-app OAuth client secret downloaded from Google Cloud Console. */
export const CLIENT_SECRET_PATH =
  process.env.GOOGLE_TASKS_CLIENT_SECRET ?? path.join(DEFAULT_CONFIG_DIR, "client_secret.json");

/** Path where the user's refresh/access token is cached after the OAuth flow completes. */
export const TOKEN_PATH =
  process.env.GOOGLE_TASKS_TOKEN_PATH ?? path.join(DEFAULT_CONFIG_DIR, "token.json");

/** Loopback port used during the one-time `npm run auth` OAuth flow. */
export const OAUTH_LOOPBACK_PORT = parseInt(process.env.GOOGLE_TASKS_OAUTH_PORT ?? "53682", 10);

export const DEFAULT_TASKLIST_ID = "@default";
