import { google, calendar_v3 } from "googleapis";
import { GaxiosError } from "gaxios";
import { REMINDER_CALENDAR_ID, REMINDER_EVENT_MINUTES, REMINDER_MINUTES } from "../constants.js";
import { getSharedAuth } from "./authCache.js";

/**
 * Google Tasks has no notification mechanism (its `due` field is date-only), so tasks
 * created with `due_datetime` get a linked Google Calendar event whose popup reminders
 * do the actual notifying.
 *
 * The task -> event link lives on the event itself, as private extended properties
 * (`gtasksTaskId` / `gtasksTaskListId`). There's no sidecar file to lose or keep in sync:
 * finding an event again is an `events.list` filtered on that property.
 *
 * The task is the source of truth, so every public function here is non-throwing:
 * failures are logged to stderr and returned as `{ status: "failed", warning }`.
 */

const TASK_ID_PROP = "gtasksTaskId";
const TASKLIST_ID_PROP = "gtasksTaskListId";
const TITLE_PREFIX = "[DUE] ";

export type ReminderStatus = "created" | "updated" | "deleted" | "none" | "failed";

export interface ReminderResult {
  status: ReminderStatus;
  calendar_id?: string;
  event_id?: string;
  /** Present when status is "failed"; the task operation itself still succeeded. */
  warning?: string;
}

function getCalendarApi(): calendar_v3.Calendar {
  return google.calendar({ version: "v3", auth: getSharedAuth() });
}

function describeCalendarError(error: unknown): string {
  if (error instanceof GaxiosError) {
    const status = error.response?.status;
    const data = error.response?.data as { error?: string | { message?: string } } | undefined;
    const apiMessage = typeof data?.error === "object" ? data.error?.message : undefined;
    if (status === 403 || status === 401) {
      return (
        `Calendar access denied (${status})${apiMessage ? `: ${apiMessage}` : ""}. ` +
        "Re-run `google-tasks-mcp-auth` once to grant the calendar.events scope, and make sure " +
        "the Google Calendar API is enabled in your Cloud project."
      );
    }
    if (status === 404) {
      return `Calendar '${REMINDER_CALENDAR_ID}' not found (404). Check GOOGLE_TASKS_CALENDAR_ID.`;
    }
    return `Calendar API request failed${status ? ` (${status})` : ""}${apiMessage ? `: ${apiMessage}` : ""}`;
  }
  return error instanceof Error ? error.message : String(error);
}

function isGone(error: unknown): boolean {
  const status = error instanceof GaxiosError ? error.response?.status : undefined;
  return status === 404 || status === 410;
}

function fail(op: string, error: unknown): ReminderResult {
  const warning = `Calendar reminder ${op} failed (task was still saved): ${describeCalendarError(error)}`;
  console.error(`[google-tasks-mcp] ${warning}`);
  return { status: "failed", calendar_id: REMINDER_CALENDAR_ID, warning };
}

async function findEvents(api: calendar_v3.Calendar, taskId: string): Promise<calendar_v3.Schema$Event[]> {
  const res = await api.events.list({
    calendarId: REMINDER_CALENDAR_ID,
    privateExtendedProperty: [`${TASK_ID_PROP}=${taskId}`],
    showDeleted: false,
    maxResults: 10,
  });
  return (res.data.items ?? []).filter((e) => e.status !== "cancelled");
}

function buildEventBody(p: {
  taskId: string;
  taskListId: string;
  title: string;
  notes?: string;
  link?: string;
  dueDatetime: string;
}): calendar_v3.Schema$Event {
  const startMs = Date.parse(p.dueDatetime);
  const endMs = startMs + REMINDER_EVENT_MINUTES * 60_000;
  const description = [p.notes, p.link ? `Google Task: ${p.link}` : "Linked to a Google Task."]
    .filter(Boolean)
    .join("\n\n");
  return {
    summary: `${TITLE_PREFIX}${p.title}`,
    description,
    start: { dateTime: new Date(startMs).toISOString() },
    end: { dateTime: new Date(endMs).toISOString() },
    // Reminders are the whole point; don't let the calendar's own defaults add noise.
    reminders: {
      useDefault: false,
      overrides: REMINDER_MINUTES.map((minutes) => ({ method: "popup", minutes })),
    },
    extendedProperties: { private: { [TASK_ID_PROP]: p.taskId, [TASKLIST_ID_PROP]: p.taskListId } },
  };
}

/** Creates the linked reminder event, or updates it in place if one already exists (idempotent). */
export async function upsertReminder(p: {
  taskId: string;
  taskListId: string;
  title: string;
  notes?: string;
  link?: string;
  dueDatetime: string;
}): Promise<ReminderResult> {
  try {
    const api = getCalendarApi();
    const body = buildEventBody(p);
    const [existing, ...duplicates] = await findEvents(api, p.taskId);
    let eventId: string | null | undefined;
    let status: ReminderStatus;
    if (existing?.id) {
      const res = await api.events.patch({ calendarId: REMINDER_CALENDAR_ID, eventId: existing.id, requestBody: body });
      eventId = res.data.id ?? existing.id;
      status = "updated";
    } else {
      const res = await api.events.insert({ calendarId: REMINDER_CALENDAR_ID, requestBody: body });
      eventId = res.data.id;
      status = "created";
    }
    // Self-heal if a race ever produced more than one event for the same task.
    for (const dup of duplicates) {
      if (dup.id) await api.events.delete({ calendarId: REMINDER_CALENDAR_ID, eventId: dup.id }).catch(() => undefined);
    }
    return { status, calendar_id: REMINDER_CALENDAR_ID, ...(eventId ? { event_id: eventId } : {}) };
  } catch (error) {
    return fail("create/update", error);
  }
}

/** Keeps an existing event's title/notes in step with the task. No-op if the task has no event. */
export async function syncReminderDetails(p: {
  taskId: string;
  title?: string;
  notes?: string;
}): Promise<ReminderResult> {
  try {
    const api = getCalendarApi();
    const [existing] = await findEvents(api, p.taskId);
    if (!existing?.id) return { status: "none" };
    const patch: calendar_v3.Schema$Event = {};
    if (p.title !== undefined) patch.summary = `${TITLE_PREFIX}${p.title}`;
    if (p.notes !== undefined) patch.description = p.notes;
    if (!Object.keys(patch).length) return { status: "none", event_id: existing.id };
    await api.events.patch({ calendarId: REMINDER_CALENDAR_ID, eventId: existing.id, requestBody: patch });
    return { status: "updated", calendar_id: REMINDER_CALENDAR_ID, event_id: existing.id };
  } catch (error) {
    return fail("sync", error);
  }
}

/** Deletes the task's linked event(s), if any. Already-gone events count as success. */
export async function deleteReminder(taskId: string): Promise<ReminderResult> {
  try {
    const api = getCalendarApi();
    const events = await findEvents(api, taskId);
    if (!events.length) return { status: "none" };
    let lastId: string | undefined;
    for (const e of events) {
      if (!e.id) continue;
      try {
        await api.events.delete({ calendarId: REMINDER_CALENDAR_ID, eventId: e.id });
      } catch (err) {
        if (!isGone(err)) throw err;
      }
      lastId = e.id;
    }
    return { status: "deleted", calendar_id: REMINDER_CALENDAR_ID, ...(lastId ? { event_id: lastId } : {}) };
  } catch (error) {
    return fail("delete", error);
  }
}

/** One-line note for appending to markdown tool output. */
export function reminderNote(r: ReminderResult | undefined): string {
  if (!r || r.status === "none") return "";
  if (r.status === "failed") return `\n\n⚠️ ${r.warning}`;
  return `\n\n🔔 Calendar reminder ${r.status} (event \`${r.event_id ?? "?"}\`).`;
}
