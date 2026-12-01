// Integration tests for Calendar reminder events. Runs against the compiled dist/ with
// in-memory fakes standing in for the Tasks and Calendar APIs (no network, no real auth).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GaxiosError } from "gaxios";

// Fake credentials + config must be in place before the server modules are imported.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gtasks-test-"));
fs.writeFileSync(
  path.join(tmp, "client_secret.json"),
  JSON.stringify({ installed: { client_id: "id", client_secret: "secret" } })
);
fs.writeFileSync(path.join(tmp, "token.json"), JSON.stringify({ access_token: "x", refresh_token: "y" }));
process.env.GOOGLE_TASKS_CLIENT_SECRET = path.join(tmp, "client_secret.json");
process.env.GOOGLE_TASKS_TOKEN_PATH = path.join(tmp, "token.json");
process.env.GOOGLE_TASKS_CALENDAR_ID = "school@group.calendar.google.com";

const { google } = await import("googleapis");
const { registerTaskTools } = await import("../dist/tools/tasks.js");

// ---- Fakes ---------------------------------------------------------------------

let events, tasks, calendarCalls, failInsert, nextId;

function reset() {
  events = new Map();
  tasks = new Map();
  calendarCalls = [];
  failInsert = false;
  nextId = 1;
}

function apiError(status) {
  const e = new GaxiosError("boom", {}, { status, data: { error: { message: "denied" } } });
  e.response = { status, data: { error: { message: "denied" } } };
  return e;
}

google.calendar = () => ({
  events: {
    async list(p) {
      calendarCalls.push(["list", p]);
      const [k, v] = p.privateExtendedProperty[0].split("=");
      const items = [...events.values()].filter((e) => e.extendedProperties?.private?.[k] === v);
      return { data: { items } };
    },
    async insert(p) {
      calendarCalls.push(["insert", p]);
      if (failInsert) throw apiError(403);
      const id = `ev${nextId++}`;
      events.set(id, { id, ...structuredClone(p.requestBody) });
      return { data: { id } };
    },
    async patch(p) {
      calendarCalls.push(["patch", p]);
      Object.assign(events.get(p.eventId), structuredClone(p.requestBody));
      return { data: { id: p.eventId } };
    },
    async delete(p) {
      calendarCalls.push(["delete", p]);
      if (!events.delete(p.eventId)) throw apiError(404);
      return { data: {} };
    },
  },
});

google.tasks = () => ({
  tasks: {
    async insert(p) {
      const id = `t${nextId++}`;
      const t = { id, status: "needsAction", webViewLink: `https://tasks/${id}`, ...p.requestBody };
      tasks.set(id, t);
      return { data: t };
    },
    async patch(p) {
      const t = tasks.get(p.task);
      for (const [k, v] of Object.entries(p.requestBody)) {
        if (v === null) delete t[k];
        else t[k] = v;
      }
      return { data: t };
    },
    async delete(p) {
      tasks.delete(p.task);
      return { data: {} };
    },
  },
});

const handlers = {};
registerTaskTools({ registerTool: (name, _cfg, fn) => (handlers[name] = fn) });

const call = (name, params) => handlers[name]({ tasklist_id: "@default", response_format: "json", ...params });
const parse = (res) => JSON.parse(res.content[0].text);

const DUE = "2026-12-02T20:00:00-05:00";

// ---- Tests ---------------------------------------------------------------------

test("create with due_datetime makes a correctly shaped linked event", async () => {
  reset();
  const res = await call("google_tasks_create_task", { title: "Essay", notes: "Chapter 3", due_datetime: DUE });
  assert.ok(!res.isError);
  const out = parse(res);
  assert.equal(out.reminder.status, "created");
  assert.equal(out.due, "2026-12-02T00:00:00.000Z", "date-only due derived from due_datetime's own date");

  assert.equal(events.size, 1);
  const ev = [...events.values()][0];
  assert.equal(ev.summary, "[DUE] Essay");
  assert.equal(new Date(ev.start.dateTime).getTime(), Date.parse(DUE));
  assert.ok(new Date(ev.end.dateTime) >= new Date(ev.start.dateTime));
  assert.deepEqual(ev.reminders, {
    useDefault: false,
    overrides: [
      { method: "popup", minutes: 1440 },
      { method: "popup", minutes: 720 },
      { method: "popup", minutes: 240 },
    ],
  });
  assert.equal(ev.extendedProperties.private.gtasksTaskId, out.id);
  assert.ok(calendarCalls.every(([, p]) => p.calendarId === "school@group.calendar.google.com"));
});

test("create without due_datetime makes no Calendar calls", async () => {
  reset();
  const out = parse(await call("google_tasks_create_task", { title: "Plain", due: "2026-12-02T00:00:00Z" }));
  assert.equal(out.reminder, undefined);
  assert.equal(calendarCalls.length, 0);
});

test("re-running update with due_datetime updates the same event (idempotent)", async () => {
  reset();
  const { id } = parse(await call("google_tasks_create_task", { title: "Lab", due_datetime: DUE }));
  const later = "2026-12-03T09:30:00-05:00";
  const a = parse(await call("google_tasks_update_task", { task_id: id, due_datetime: later }));
  const b = parse(await call("google_tasks_update_task", { task_id: id, due_datetime: later }));
  assert.equal(a.reminder.status, "updated");
  assert.equal(b.reminder.status, "updated");
  assert.equal(events.size, 1, "no duplicate events");
  assert.equal(new Date([...events.values()][0].start.dateTime).getTime(), Date.parse(later));
  assert.equal(calendarCalls.filter(([op]) => op === "insert").length, 1);
});

test("update_task with due_datetime on a task that had none creates the event", async () => {
  reset();
  const { id } = parse(await call("google_tasks_create_task", { title: "Later" }));
  const out = parse(await call("google_tasks_update_task", { task_id: id, due_datetime: DUE }));
  assert.equal(out.reminder.status, "created");
  assert.equal(events.size, 1);
});

test("title-only update renames the linked event", async () => {
  reset();
  const { id } = parse(await call("google_tasks_create_task", { title: "Old", due_datetime: DUE }));
  await call("google_tasks_update_task", { task_id: id, title: "New" });
  assert.equal([...events.values()][0].summary, "[DUE] New");
});

test("title-only update on a task with no event is a no-op", async () => {
  reset();
  const { id } = parse(await call("google_tasks_create_task", { title: "Old" }));
  const res = await call("google_tasks_update_task", { task_id: id, title: "New" });
  assert.ok(!res.isError);
  assert.equal(events.size, 0);
});

test("update with due: null still clears the task's due date", async () => {
  reset();
  const { id } = parse(await call("google_tasks_create_task", { title: "T", due: "2026-12-02T00:00:00Z" }));
  await call("google_tasks_update_task", { task_id: id, due: null });
  assert.equal(tasks.get(id).due, undefined);
});

test("due_datetime: null deletes the event", async () => {
  reset();
  const { id } = parse(await call("google_tasks_create_task", { title: "T", due_datetime: DUE }));
  const out = parse(await call("google_tasks_update_task", { task_id: id, due_datetime: null }));
  assert.equal(out.reminder.status, "deleted");
  assert.equal(events.size, 0);
});

test("complete_task deletes the event; completing again is harmless", async () => {
  reset();
  const { id } = parse(await call("google_tasks_create_task", { title: "T", due_datetime: DUE }));
  const out = parse(await call("google_tasks_complete_task", { task_id: id }));
  assert.equal(out.status, "completed");
  assert.equal(out.reminder.status, "deleted");
  assert.equal(events.size, 0);
  const again = await call("google_tasks_complete_task", { task_id: id });
  assert.ok(!again.isError);
});

test("update_task status=completed deletes the event", async () => {
  reset();
  const { id } = parse(await call("google_tasks_create_task", { title: "T", due_datetime: DUE }));
  await call("google_tasks_update_task", { task_id: id, status: "completed" });
  assert.equal(events.size, 0);
});

test("delete_task deletes the event", async () => {
  reset();
  const { id } = parse(await call("google_tasks_create_task", { title: "T", due_datetime: DUE }));
  const res = await call("google_tasks_delete_task", { task_id: id });
  assert.ok(!res.isError);
  assert.equal(res.structuredContent.reminder.status, "deleted");
  assert.equal(events.size, 0);
  assert.equal(tasks.size, 0);
});

test("a Calendar failure does not fail task creation; warning is returned", async () => {
  reset();
  failInsert = true;
  const res = await call("google_tasks_create_task", { title: "Resilient", due_datetime: DUE });
  assert.ok(!res.isError, "task creation must succeed");
  assert.equal(tasks.size, 1, "task exists");
  const out = parse(res);
  assert.equal(out.reminder.status, "failed");
  assert.match(out.reminder.warning, /google-tasks-mcp-auth/);
});

test("markdown output mentions the reminder", async () => {
  reset();
  const res = await call("google_tasks_create_task", { title: "MD", due_datetime: DUE, response_format: "markdown" });
  assert.match(res.content[0].text, /Calendar reminder created/);
});

test("due_datetime validation requires an explicit UTC offset", async () => {
  const { CreateTaskInputSchema, UpdateTaskInputSchema } = await import("../dist/schemas/schemas.js");
  const ok = (v) => CreateTaskInputSchema.safeParse({ title: "x", due_datetime: v }).success;
  assert.ok(ok("2026-12-02T20:00:00-05:00"));
  assert.ok(ok("2026-12-02T20:00:00Z"));
  assert.ok(!ok("2026-12-02T20:00:00"), "no offset");
  assert.ok(!ok("2026-12-02"), "date only");
  assert.ok(!ok("garbage"));
  assert.ok(UpdateTaskInputSchema.safeParse({ task_id: "a", due_datetime: null }).success);
});

test("OAuth scopes include calendar.events and tasks", async () => {
  const { OAUTH_SCOPES } = await import("../dist/constants.js");
  assert.ok(OAUTH_SCOPES.includes("https://www.googleapis.com/auth/calendar.events"));
  assert.ok(OAUTH_SCOPES.includes("https://www.googleapis.com/auth/tasks"));
});
