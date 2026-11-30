import test from "node:test";
import assert from "node:assert/strict";
import { computeNextRun, validateScheduleConfig, runDueSchedules } from "../core/scheduler.mjs";
import { createStore } from "../server/store.mjs";
import { createInitialState } from "../core/state.mjs";
import { testApp, call } from "./helpers.mjs";

const config = (overrides = {}) => ({
  name: "매일 상품 가격 갱신",
  workflowId: "wf-commerce",
  frequency: "daily",
  time: "09:00",
  daysOfWeek: [],
  timezone: "Asia/Seoul",
  enabled: true,
  ...overrides,
});
const dueSchedule = (overrides = {}) => ({
  id: "schedule-daily",
  ...config(),
  createdAt: "2026-11-23T00:00:00.000Z",
  updatedAt: "2026-11-23T00:00:00.000Z",
  nextRunAt: "2026-11-24T00:00:00.000Z",
  lastRunAt: null,
  lastRunId: null,
  lastError: null,
  ...overrides,
});
async function appWithSchedules(...schedules) {
  const app = await testApp();
  await app.store.update((s) => s.schedules.push(...schedules));
  return app;
}

test("Seoul daily scheduling respects timezone, strict future boundary and date rollover", () => {
  assert.equal(
    computeNextRun(config(), "2026-11-23T23:59:59.000Z"),
    "2026-11-24T00:00:00.000Z",
  );
  assert.equal(
    computeNextRun(config(), "2026-11-24T00:00:00.000Z"),
    "2026-11-25T00:00:00.000Z",
  );
  assert.equal(
    computeNextRun(config({ time: "00:00" }), "2026-12-31T15:00:00.000Z"),
    "2027-01-01T15:00:00.000Z",
  );
  assert.equal(
    computeNextRun(
      config({ timezone: "UTC", time: "09:00" }),
      "2026-11-24T00:00:00.000Z",
    ),
    "2026-11-24T09:00:00.000Z",
  );
});

test("weekly schedules select only requested local weekdays including Sunday and next week", () => {
  const weekly = config({ frequency: "weekly", daysOfWeek: [1, 3] });
  assert.equal(
    computeNextRun(weekly, "2026-11-24T00:00:00.000Z"),
    "2026-11-25T00:00:00.000Z",
  );
  assert.equal(
    computeNextRun(
      config({ frequency: "weekly", daysOfWeek: [0] }),
      "2026-11-28T15:00:00.000Z",
    ),
    "2026-11-29T00:00:00.000Z",
  );
  assert.equal(
    computeNextRun(
      config({ frequency: "weekly", daysOfWeek: [2] }),
      "2026-11-24T00:00:00.000Z",
    ),
    "2026-12-01T00:00:00.000Z",
  );
  assert.deepEqual(
    validateScheduleConfig(
      config({ frequency: "weekly", daysOfWeek: [3, 1, 3] }),
    ).daysOfWeek,
    [1, 3],
  );
});

test("disabled schedules have no next run and invalid schedules are rejected", () => {
  assert.equal(
    computeNextRun(config({ enabled: false }), "2026-11-24T00:00:00.000Z"),
    null,
  );
  for (const override of [
    { time: "24:00" },
    { time: "9:00" },
    { time: "12:60" },
    { timezone: "America/New_York" },
    { frequency: "monthly" },
    { frequency: "weekly", daysOfWeek: [] },
    { frequency: "weekly", daysOfWeek: [7] },
    { frequency: "weekly", daysOfWeek: ["1"] },
    { enabled: "true" },
    { name: "" },
  ])
    assert.throws(() => validateScheduleConfig(config(override)));
  assert.throws(() => computeNextRun(config(), "invalid"), /기준 시각/);
});


test("due tick claims before execution and dispatches an occurrence exactly once across restart", async () => {
  const store = createStore((() => { const s = createInitialState(); s.schedules.push(dueSchedule()); return s; })(), null);
  let calls = 0;
  const execute = async (workflowId, metadata) => {
    calls++;
    assert.equal(store.read().schedules[0].nextRunAt, "2026-11-25T00:00:00.000Z");
    assert.equal(metadata.scheduledFor, "2026-11-24T00:00:00.000Z");
    return { run: { id: "run-1", status: "succeeded", startedAt: "2026-11-24T00:00:15.000Z", nodes: [] } };
  };
  const outcomes = await runDueSchedules(store, execute, "2026-11-24T00:00:15.000Z");
  assert.equal(calls, 1);
  assert.equal(outcomes[0].status, "succeeded");
  assert.equal(store.read().schedules[0].lastRunId, "run-1");
  await runDueSchedules(store, execute, "2026-11-24T00:00:30.000Z");
  const restarted = createStore(store.read(), null);
  await runDueSchedules(restarted, execute, "2026-11-24T00:00:45.000Z");
  assert.equal(calls, 1);
});

test("scheduled tick runs the real workflow with trigger metadata", async () => {
  const app = await appWithSchedules(dueSchedule());
  const outcomes = await app.tick("2026-11-24T00:00:15.000Z");
  assert.equal(outcomes[0].status, "succeeded");
  const saved = app.store.read();
  const run = saved.runs[0];
  assert.equal(run.trigger, "scheduled");
  assert.equal(run.scheduleId, "schedule-daily");
  assert.equal(run.scheduledFor, "2026-11-24T00:00:00.000Z");
  assert.equal(saved.schedules[0].lastRunId, run.id);
  assert.equal(saved.schedules[0].lastError, null);
  await app.close();
});

test("overdue schedules coalesce missed intervals and paused schedules never dispatch", async () => {
  const app = await appWithSchedules(dueSchedule({ nextRunAt: "2026-11-01T00:00:00.000Z" }), dueSchedule({ id: "paused", enabled: false }));
  const outcomes = await app.tick("2026-11-24T00:00:15.000Z");
  assert.equal(outcomes.length, 1);
  const saved = app.store.read();
  assert.equal(saved.runs.length, 1);
  assert.equal(saved.runs[0].scheduledFor, "2026-11-01T00:00:00.000Z");
  assert.equal(saved.schedules[0].nextRunAt, "2026-11-25T00:00:00.000Z");
  await app.close();
});

test("two schedules for one workflow at the same tick both dispatch once, one after another", async () => {
  const app = await appWithSchedules(dueSchedule(), dueSchedule({ id: "second", name: "두 번째 예약" }));
  const outcomes = await app.tick("2026-11-24T00:00:15.000Z");
  assert.deepEqual(outcomes.map((o) => o.status), ["succeeded", "succeeded"]);
  const saved = app.store.read();
  assert.notEqual(saved.schedules[0].lastRunId, saved.schedules[1].lastRunId);
  await app.close();
});

test("failed scheduled test keeps the previous mart and exposes last error", async () => {
  const app = await appWithSchedules(dueSchedule());
  await app.tick("2026-11-24T00:00:15.000Z");
  const before = app.store.read().datasets.find((d) => d.id === "mart.product_latest");
  const workflow = app.store.read().workflows[0];
  workflow.nodes.find((n) => n.id === "mart-products").config.tests.push({ type: "min_rows", min: 1000 });
  assert.equal((await call(app, `/api/workflows/${workflow.id}`, "PUT", workflow)).status, 200);
  await app.tick("2026-11-25T00:00:15.000Z");
  const saved = app.store.read();
  assert.equal(saved.runs[0].status, "failed");
  assert.match(saved.schedules[0].lastError, /min_rows\(1000\)/);
  assert.equal(saved.runs[0].nodes.find((n) => n.nodeId === "graph").status, "skipped");
  assert.equal(saved.datasets.find((d) => d.id === "mart.product_latest").runId, before.runId, "failed model keeps prior metadata");
  await app.close();
});

test("schedule for a missing workflow records the error and advances", async () => {
  const app = await appWithSchedules(dueSchedule({ workflowId: "missing" }));
  const first = await app.tick("2026-11-24T00:00:15.000Z");
  assert.match(first[0].error, /워크플로/);
  assert.match(app.store.read().schedules[0].lastError, /워크플로/);
  assert.equal(app.store.read().schedules[0].nextRunAt, "2026-11-25T00:00:00.000Z");
  assert.deepEqual(await app.tick("2026-11-24T00:00:30.000Z"), []);
  await app.close();
});

test("run-now is real, keeps next occurrence and works when paused", async () => {
  const app = await testApp();
  const schedule = (await call(app, "/api/schedules", "POST", config())).body;
  const result = await call(app, `/api/schedules/${schedule.id}/run-now?wait=true`, "POST", {});
  assert.equal(result.status, 200);
  assert.equal(result.body.run.trigger, "schedule-test");
  assert.equal(result.body.run.scheduleId, schedule.id);
  assert.equal(result.body.schedule.nextRunAt, schedule.nextRunAt);
  assert.equal(result.body.schedule.lastRunId, result.body.run.id);
  await call(app, `/api/schedules/${schedule.id}/toggle`, "POST", { enabled: false });
  const paused = await call(app, `/api/schedules/${schedule.id}/run-now?wait=true`, "POST", {});
  assert.equal(paused.body.run.status, "succeeded");
  assert.equal(paused.body.schedule.nextRunAt, null);
  const queued = await call(app, `/api/schedules/${schedule.id}/run-now`, "POST", {});
  assert.equal(queued.status, 202);
  await app.runner.idle();
  await app.close();
});

test("API rejects malformed schedules, missing workflow and system-field overrides", async () => {
  const app = await testApp();
  assert.equal((await call(app, "/api/schedules", "POST", config({ workflowId: "missing" }))).status, 404);
  assert.equal((await call(app, "/api/schedules", "POST", config({ time: "25:00" }))).status, 400);
  const schedule = (await call(app, "/api/schedules", "POST", config())).body;
  assert.equal((await call(app, `/api/schedules/${schedule.id}/toggle`, "POST", { enabled: "yes" })).status, 400);
  const edited = await call(app, `/api/schedules/${schedule.id}`, "PUT", { id: "other", nextRunAt: "2000-01-01T00:00:00Z", lastRunId: "spoofed" });
  assert.equal(edited.body.id, schedule.id);
  assert.equal(edited.body.nextRunAt, schedule.nextRunAt);
  assert.equal(edited.body.lastRunId, null);
  assert.equal((await call(app, "/api/schedules/missing/run-now", "POST", {})).status, 404);
  assert.equal((await call(app, "/api/workflows/wf-commerce", "DELETE")).status, 400, "workflow with schedules cannot be deleted");
  assert.equal((await call(app, `/api/schedules/${schedule.id}`, "DELETE")).status, 200);
  await app.close();
});

test("run history keeps the latest 1000 runs", async () => {
  const app = await testApp();
  await app.store.update((s) => (s.runs = Array.from({ length: 1000 }, (_, i) => ({ id: `old-${i}`, status: "succeeded", nodes: [] }))));
  const result = await call(app, "/api/workflows/wf-commerce/run?wait=true", "POST", {});
  const saved = app.store.read();
  assert.equal(saved.runs.length, 1000);
  assert.equal(saved.runs[0].id, result.body.run.id);
  assert.equal(saved.runs.at(-1).id, "old-998");
  await app.close();
});
