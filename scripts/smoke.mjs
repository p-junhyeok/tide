import assert from "node:assert/strict";

const origin = process.env.TIDE_BASE_URL || "http://127.0.0.1:4318";
async function api(path, method = "GET", body) {
  const response = await fetch(`${origin}${path}`, {
    method,
    signal: AbortSignal.timeout(60000),
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  assert.ok(response.ok, `${method} ${path}: ${JSON.stringify(result)}`);
  return result;
}
const rpc = (method, params) => api("/mcp", "POST", { jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) });

const state = await api("/api/state");
assert.ok(state.workflows.some((w) => w.id === "wf-commerce"), "fresh sample workspace must exist");
assert.ok(state.capabilities.python, "container ships python3 for crawlers");
const { run, datasets } = await api("/api/workflows/wf-commerce/run?wait=true", "POST", {});
assert.equal(run.status, "succeeded", JSON.stringify(run.nodes.filter((n) => n.status !== "succeeded")));
const rows = Object.fromEntries(datasets.map((d) => [d.id, d.rowCount]));
assert.equal(rows["raw.product_prices"], 99);
assert.equal(rows["staging.stg_product_prices"], 96);
assert.equal(rows["mart.product_latest"], 12);
const answer = await api("/api/chat", "POST", { question: "평균 가격은 얼마야?" });
assert.match(answer.answer, /42,083원/);
assert.equal(answer.sources[0].runId, run.id);
const tools = await rpc("tools/list");
assert.ok(tools.result.tools.some((t) => t.name === "search_entities"));
const hop = await rpc("tools/call", { name: "ask", arguments: { question: "김민수가 주문한 상품은?" } });
assert.match(hop.result.structuredContent.answer, /상품 3개/);
const crawler = await api("/api/crawlers/crawler-example/test-run", "POST", {});
assert.equal(crawler.status, "succeeded", crawler.error);
let schedule;
try {
  schedule = await api("/api/schedules", "POST", { name: "Container smoke test", workflowId: "wf-commerce", frequency: "daily", time: "09:00", timezone: "Asia/Seoul", enabled: false });
  const scheduled = await api(`/api/schedules/${schedule.id}/run-now?wait=true`, "POST", {});
  assert.equal(scheduled.run.status, "succeeded");
  assert.equal(scheduled.schedule.lastRunId, scheduled.run.id);
} finally {
  if (schedule) await api(`/api/schedules/${schedule.id}`, "DELETE");
}
const health = await api("/health");
assert.equal(health.status, "ok");
console.log("PASS: container sample 99 → 96 → 12 → graph, rule chat with provenance, MCP tools, Python crawler, schedule run-now.");
