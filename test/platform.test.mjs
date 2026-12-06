import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { testApp, call, runWorkflow, saveWorkflow, node } from "./helpers.mjs";
import { runCrawler } from "../core/crawler.mjs";
import { createApp } from "../server/app.mjs";

const blankWorkflow = async (app, name = "테스트") => (await call(app, "/api/workflows", "POST", { name })).body;
const statusOf = (run, id) => run.nodes.find((n) => n.nodeId === id);

test("sample workflow loads raw → staging → mart → graph with the documented counts", async () => {
  const app = await testApp();
  const { run, datasets } = await runWorkflow(app);
  assert.equal(run.status, "succeeded");
  assert.equal(run.trigger, "manual");
  const rows = Object.fromEntries(datasets.map((d) => [d.id, d.rowCount]));
  assert.equal(rows["raw.product_prices"], 99);
  assert.equal(rows["staging.stg_product_prices"], 96);
  assert.equal(rows["mart.product_latest"], 12);
  assert.equal(rows["mart.order_items"], 30);
  assert.equal(statusOf(run, "graph").outputRows, 59);
  const avg = await call(app, "/api/query", "POST", { sql: "select round(avg(price)) as avg_price from mart.product_latest" });
  assert.equal(avg.body.rows[0].avg_price, 42083);
  const mart = app.store.read().datasets.find((d) => d.id === "mart.product_latest");
  assert.deepEqual(mart.upstream, ["staging.stg_product_prices"]);
  assert.deepEqual(mart.columns.find((c) => c.name === "price").synonyms.slice(0, 1), ["가격"]);
  assert.equal(app.store.read().datasets.find((d) => d.id === "raw.product_prices").origin.kind, "sample");
  const rerun = await runWorkflow(app);
  assert.equal(rerun.run.status, "succeeded", "re-running replaces tables without catalog errors");
  await app.close();
});

test("run API is asynchronous, exposes live progress and rejects concurrent runs of one workflow", async () => {
  const app = await testApp();
  const first = await call(app, "/api/workflows/wf-commerce/run", "POST", {});
  assert.equal(first.status, 202);
  assert.equal((await call(app, "/api/workflows/wf-commerce/run", "POST", {})).status, 409);
  await app.runner.idle();
  const run = (await call(app, `/api/runs/${first.body.runId}`)).body;
  assert.equal(run.status, "succeeded");
  assert.ok(run.nodes.every((n) => n.status === "succeeded" && n.logs.length));
  await app.close();
});

test("workflow validation explains cycles, missing upstream, DDL and cross-workflow table clashes", async () => {
  const app = await testApp();
  const wf = await blankWorkflow(app);
  const src = node("s", "source", "원천", { kind: "sample", sample: "customers", table: "people" });
  const model = node("m", "model", "모델", { name: "people_mart", layer: "mart", sql: "select * from {{ source('people') }}" });
  let res = await saveWorkflow(app, { ...wf, nodes: [src, model], edges: [] });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /'원천' 작업을 이 작업 앞에 연결하세요/);
  res = await saveWorkflow(app, { ...wf, nodes: [src, { ...model, config: { ...model.config, sql: "drop table raw.people" } }], edges: [{ source: "s", target: "m" }] });
  assert.match(res.body.error, /SELECT 또는 WITH/);
  const m2 = node("m2", "model", "모델2", { name: "m2", layer: "mart", sql: "select * from {{ ref('people_mart') }}" });
  res = await saveWorkflow(app, { ...wf, nodes: [src, model, m2], edges: [{ source: "s", target: "m" }, { source: "m", target: "m2" }, { source: "m2", target: "m" }] });
  assert.match(res.body.error, /순환/);
  res = await saveWorkflow(app, { ...wf, nodes: [node("s", "source", "중복", { kind: "sample", sample: "customers", table: "customers" })], edges: [] });
  assert.match(res.body.error, /다른 워크플로 '커머스/);
  res = await saveWorkflow(app, { ...wf, nodes: [{ ...src, config: { ...src.config, table: "Bad-Name" } }], edges: [] });
  assert.match(res.body.error, /영문 소문자/);
  res = await saveWorkflow(app, { ...wf, nodes: [src, model], edges: [{ source: "s", target: "m" }] });
  assert.equal(res.status, 200);
  await app.close();
});

test("a failing node skips only its descendants; independent branches and retries still run", async () => {
  const app = await testApp();
  const wf = await blankWorkflow(app);
  const nodes = [
    node("ok", "source", "정상 원천", { kind: "sample", sample: "customers", table: "people" }),
    node("bad", "source", "실패 원천", { kind: "crawler", crawlerId: "crawler-missing", table: "broken" }, { retries: 2 }),
    node("after-bad", "model", "실패 뒤 모델", { name: "broken_mart", layer: "mart", sql: "select * from {{ source('broken') }}" }),
    node("after-ok", "model", "정상 뒤 모델", { name: "people_mart", layer: "mart", sql: "select customer_id, name from {{ source('people') }}" }),
  ];
  assert.equal((await saveWorkflow(app, { ...wf, nodes, edges: [{ source: "bad", target: "after-bad" }, { source: "ok", target: "after-ok" }] })).status, 200);
  const { run } = await runWorkflow(app, wf.id);
  assert.equal(run.status, "failed");
  assert.equal(statusOf(run, "bad").status, "failed");
  assert.equal(statusOf(run, "bad").attempts, 3);
  assert.equal(statusOf(run, "after-bad").status, "skipped");
  assert.equal(statusOf(run, "after-ok").status, "succeeded");
  assert.equal(run.summary.nodesSkipped, 1);
  await app.close();
});

test("model tests block publishing and keep the last good table", async () => {
  const app = await testApp();
  await runWorkflow(app);
  const wf = app.store.read().workflows[0];
  wf.nodes.find((n) => n.id === "mart-customers").config.tests = [{ type: "accepted_values", column: "tier", values: ["VIP"] }];
  assert.equal((await saveWorkflow(app, wf)).status, 200);
  const { run } = await runWorkflow(app);
  const entry = statusOf(run, "mart-customers");
  assert.equal(entry.status, "failed");
  assert.equal(entry.tests[0].status, "failed");
  assert.ok(entry.tests[0].examples.length > 0);
  assert.equal(statusOf(run, "graph").status, "skipped");
  const kept = await call(app, "/api/query", "POST", { sql: "select count(*) as n from mart.dim_customers" });
  assert.equal(kept.body.rows[0].n, 8);
  const staged = await call(app, "/api/query", "POST", { sql: "select count(*) as n from information_schema.tables where table_name like '__tide_%'" });
  assert.equal(staged.status, 400, "information_schema is not queryable from the read-only console");
  await app.close();
});

test("file uploads (CSV, JSONL) load into raw tables, append accumulates, model preview works before saving", async () => {
  const app = await testApp();
  const csv = "order_id,amount,city\nA-1,1000,서울\nA-2,2500,부산\nA-3,700,서울\n";
  const upload = await call(app, "/api/uploads?name=orders.csv", "POST", new TextEncoder().encode(csv), { "Content-Type": "application/octet-stream" });
  assert.equal(upload.status, 201);
  assert.equal(upload.body.format, "csv");
  const bad = await call(app, "/api/uploads?name=evil.exe", "POST", new TextEncoder().encode("x"), { "Content-Type": "application/octet-stream" });
  assert.equal(bad.status, 400);
  const wf = await blankWorkflow(app);
  const src = node("f", "source", "CSV", { kind: "file", uploadId: upload.body.id, table: "csv_orders", mode: "append" });
  const model = node("m", "model", "도시별 매출", {
    name: "city_sales",
    layer: "mart",
    sql: "select city, sum(amount) as amount from {{ source('csv_orders') }} group by city",
    tests: [{ type: "unique", column: "city" }],
  });
  const draft = { ...wf, nodes: [src, model], edges: [{ source: "f", target: "m" }] };
  assert.equal((await saveWorkflow(app, draft)).status, 200);
  const preview = await call(app, `/api/workflows/${wf.id}/preview`, "POST", { nodeId: "m" });
  assert.equal(preview.status, 400);
  assert.match(preview.body.error, /앞 단계 작업을 먼저 실행/);
  await runWorkflow(app, wf.id);
  const second = await runWorkflow(app, wf.id);
  assert.equal(statusOf(second.run, "f").outputRows, 6, "append doubles raw rows");
  const live = await call(app, `/api/workflows/${wf.id}/preview`, "POST", { nodeId: "m", sql: "select city, count(*) as n from {{ source('csv_orders') }} group by city order by city" });
  assert.deepEqual(live.body.rows, [{ city: "부산", n: 2 }, { city: "서울", n: 4 }]);
  assert.match(live.body.compiledSql, /"raw"\."csv_orders"/);
  const csvOut = await call(app, "/api/datasets/mart.city_sales/csv");
  assert.match(csvOut.body, /city,amount/);
  assert.equal((await call(app, `/api/uploads/${upload.body.id}`, "DELETE")).status, 400, "in-use uploads cannot be deleted");
  await app.close();
});

test("HTTP source sends bearer auth, follows page pagination and reads a nested records path", async (t) => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    const page = Number(new URL(req.url, "http://x").searchParams.get("page"));
    const items = page <= 2 ? [{ id: page * 10 + 1 }, { id: page * 10 + 2 }] : [];
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ result: { items } }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const previous = process.env.TIDE_ALLOW_PRIVATE_NETWORK;
  process.env.TIDE_ALLOW_PRIVATE_NETWORK = "1";
  t.after(() => (previous === undefined ? delete process.env.TIDE_ALLOW_PRIVATE_NETWORK : (process.env.TIDE_ALLOW_PRIVATE_NETWORK = previous)));
  const app = await testApp();
  const conn = await call(app, "/api/connections", "POST", {
    name: "사내 API",
    type: "http",
    url: `http://127.0.0.1:${server.address().port}/api`,
    auth: "bearer",
    secret: { token: "s3cret-token" },
  });
  assert.equal(conn.status, 201);
  assert.equal(conn.body.hasSecret, true);
  assert.equal(JSON.stringify(conn.body).includes("s3cret"), false);
  const wf = await blankWorkflow(app);
  const src = node("h", "source", "API", {
    kind: "http",
    connectionId: conn.body.id,
    url: "items",
    recordsPath: "result.items",
    pagination: { type: "page", param: "page", start: 1, maxPages: 5 },
    table: "api_items",
  });
  assert.equal((await saveWorkflow(app, { ...wf, nodes: [src], edges: [] })).status, 200);
  const { run } = await runWorkflow(app, wf.id);
  assert.equal(run.status, "succeeded", JSON.stringify(run.nodes[0].logs));
  assert.equal(run.nodes[0].outputRows, 4);
  assert.deepEqual(seen.map((s) => s.url), ["/api/items?page=1", "/api/items?page=2", "/api/items?page=3"]);
  assert.ok(seen.every((s) => s.auth === "Bearer s3cret-token"));
  const tested = await call(app, `/api/connections/${conn.body.id}/test`, "POST", { path: "items", recordsPath: "result.items" });
  assert.equal(tested.body.status, "connected");
  assert.equal(JSON.stringify(app.store.read()).includes("s3cret"), false, "secret never stored in state");
  await app.close();
});

test("HTTP sources are limited to public HTTPS unless private network access is enabled", async () => {
  const app = await testApp();
  const wf = await blankWorkflow(app);
  await saveWorkflow(app, { ...wf, nodes: [node("h", "source", "로컬", { kind: "http", url: "http://127.0.0.1:9/x", table: "x" })], edges: [] });
  const { run } = await runWorkflow(app, wf.id);
  assert.match(run.nodes[0].error, /공개 DNS 이름의 HTTPS/);
  const leaky = await call(app, "/api/connections", "POST", { name: "x", type: "http", url: "https://api.example.com/?api_key=1" });
  assert.equal(leaky.status, 400);
  await app.close();
});

test("crawler contract: stdout JSON, output files, params, timeout and non-zero exit", async () => {
  const ok = await runCrawler({ code: "import json,os\nprint(json.dumps([{'p': json.loads(os.environ['TIDE_PARAMS'])['x']}]))", params: { x: 7 } });
  assert.deepEqual(ok.records, [{ p: 7 }]);
  const file = await runCrawler({ code: "import os\nopen(os.path.join(os.environ['TIDE_OUTPUT_DIR'],'output.csv'),'w').write('a,b\\n1,2\\n')\nprint('done')" });
  assert.equal(file.kind, "file");
  assert.equal(file.format, "csv");
  assert.equal(await readFile(file.file, "utf8"), "a,b\n1,2\n");
  await file.cleanup();
  await assert.rejects(runCrawler({ code: "import time\ntime.sleep(5)", timeoutSeconds: 1 }), (e) => e.kind === "timeout" && /시간 초과/.test(e.message));
  await assert.rejects(runCrawler({ code: "import sys\nprint('boom', file=sys.stderr)\nsys.exit(3)" }), (e) => /종료 코드 3/.test(e.message) && e.logs.includes("boom"));
  await assert.rejects(runCrawler({ code: "print('not json')" }), /JSON 배열이나 JSON Lines/);
  process.env.TIDE_TEST_SECRET = "leak";
  const env = await runCrawler({ code: "import json,os\nprint(json.dumps([{'leaked': 'TIDE_TEST_SECRET' in os.environ}]))" });
  delete process.env.TIDE_TEST_SECRET;
  assert.deepEqual(env.records, [{ leaked: false }], "crawlers get a scrubbed environment");
});

test("crawler workflow node loads output, crawlers are versioned and test-run without loading", async () => {
  const app = await testApp();
  const created = await call(app, "/api/crawlers", "POST", { name: "숫자", code: "import json\nprint(json.dumps([{'n': i} for i in range(3)]))" });
  assert.equal(created.body.version, 1);
  const updated = await call(app, `/api/crawlers/${created.body.id}`, "PUT", { name: "숫자", code: "import json\nprint(json.dumps([{'n': i} for i in range(5)]))" });
  assert.equal(updated.body.version, 2);
  assert.match((await call(app, `/api/crawlers/${created.body.id}/versions/1`)).body.code, /range\(3\)/);
  const trial = await call(app, `/api/crawlers/${created.body.id}/test-run`, "POST", {});
  assert.equal(trial.body.rowCount, 5);
  const wf = await blankWorkflow(app);
  await saveWorkflow(app, { ...wf, nodes: [node("c", "source", "크롤러", { kind: "crawler", crawlerId: created.body.id, table: "numbers" })], edges: [] });
  const { run, datasets } = await runWorkflow(app, wf.id);
  assert.equal(run.status, "succeeded");
  assert.equal(datasets[0].origin.label, "크롤러: 숫자 v2");
  const example = await call(app, "/api/crawlers/crawler-example/test-run", "POST", { params: { shop: "경쟁사B" } });
  assert.equal(example.body.status, "succeeded");
  assert.equal(example.body.sample[0].shop, "경쟁사B");
  await app.close();
});

test("SQLite file source reads a table through the DuckDB sqlite extension", async () => {
  const app = await testApp();
  const dir = await mkdtemp(path.join(tmpdir(), "tide-sqlite-"));
  const dbFile = path.join(dir, "shop.db");
  await app.warehouse.run(`INSTALL sqlite; LOAD sqlite; ATTACH '${dbFile}' AS s (TYPE sqlite); CREATE TABLE s.items AS SELECT * FROM (VALUES (1, 'a'), (2, 'b')) t(id, name); DETACH s;`);
  const upload = await call(app, "/api/uploads?name=shop.db", "POST", await readFile(dbFile), { "Content-Type": "application/octet-stream" });
  assert.equal(upload.body.format, "sqlite");
  const wf = await blankWorkflow(app);
  await saveWorkflow(app, { ...wf, nodes: [node("q", "source", "SQLite", { kind: "sqlite", uploadId: upload.body.id, sourceTable: "items", table: "shop_items" })], edges: [] });
  const { run } = await runWorkflow(app, wf.id);
  assert.equal(run.status, "succeeded", JSON.stringify(run.nodes[0].logs));
  assert.equal(run.nodes[0].outputRows, 2);
  await rm(dir, { recursive: true, force: true });
  await app.close();
});

test("graph suggestion finds keys, categories and foreign keys; lineage traces entity provenance", async () => {
  const app = await testApp();
  await runWorkflow(app);
  const { body } = await call(app, "/api/graph/suggest", "POST", {});
  const entities = Object.fromEntries(body.entities.map((e) => [e.name, e]));
  assert.equal(entities.Product.key, "sku");
  assert.equal(entities.Customer.key, "customer_id");
  assert.equal(entities.Order.title, "");
  assert.ok(body.relations.some((r) => r.from.entity === "Order" && r.to.entity === "Customer"));
  assert.ok(body.relations.some((r) => r.type === "IN_CATEGORY"));
  assert.ok(body.entities.every((e) => e.reason));
  const stats = (await call(app, "/api/graph/stats")).body;
  assert.equal(stats.nodeCount, 59);
  assert.equal(stats.edgeCount, 80);
  const entity = (await call(app, `/api/graph/entities/${encodeURIComponent("Customer:C-001")}`)).body;
  assert.equal(entity.title, "김민수");
  assert.equal(entity.source_table, "mart.dim_customers");
  const lineage = (await call(app, "/api/graph/lineage?target=Order")).body;
  assert.match(lineage.summary, /샘플: orders → raw\.orders/);
  assert.ok(lineage.nodes.some((n) => n.id === "mart.product_latest"), "orders join product prices");
  const sub = (await call(app, "/api/graph/subgraph?entity=Category")).body;
  assert.ok(sub.nodes.some((n) => n.entity === "Product"));
  await app.close();
});

test("workspace persists across restart; interrupted runs are marked failed; v1 state is backed up", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "tide-data-"));
  await writeFile(path.join(dir, "state.json"), JSON.stringify({ workflows: [], runs: [], datasets: [] }));
  const silent = { warn() {} };
  let app = await createApp({ dataDir: dir, log: silent });
  assert.ok(JSON.parse(await readFile(path.join(dir, "state.v1-backup.json"), "utf8")).workflows);
  await runWorkflow(app);
  await app.store.update((s) => s.runs.unshift({ id: "ghost", status: "running", nodes: [{ status: "running" }, { status: "pending" }] }));
  await app.close();
  app = await createApp({ dataDir: dir, log: silent });
  const state = app.store.read();
  const ghost = state.runs.find((r) => r.id === "ghost");
  assert.equal(ghost.status, "failed");
  assert.deepEqual(ghost.nodes.map((n) => n.status), ["failed", "skipped"]);
  assert.equal((await call(app, "/api/query", "POST", { sql: "select count(*) as n from mart.product_latest" })).body.rows[0].n, 12);
  await app.close();
  await rm(dir, { recursive: true, force: true });
});

test("graph entity names must be unique across workflows", async () => {
  const app = await testApp();
  const wf = (await call(app, "/api/workflows", "POST", { name: "중복 그래프" })).body;
  const res = await saveWorkflow(app, {
    ...wf,
    nodes: [
      node("s", "source", "원천", { kind: "sample", sample: "customers", table: "people" }),
      node("g", "graph", "그래프", { entities: [{ name: "Customer", model: "raw.people", key: "customer_id", title: "name" }], relations: [] }),
    ],
    edges: [{ source: "s", target: "g" }],
  });
  assert.equal(res.status, 400);
  assert.match(res.body.error, /엔티티 이름 'Customer'은 다른 워크플로/);
  await app.close();
});

test("runs can be cancelled; the running crawler is killed and later nodes are skipped", async () => {
  const app = await testApp();
  const slow = (await call(app, "/api/crawlers", "POST", { name: "느린 크롤러", code: "import time\ntime.sleep(30)\nprint('[]')" })).body;
  const wf = (await call(app, "/api/workflows", "POST", { name: "취소" })).body;
  await saveWorkflow(app, {
    ...wf,
    nodes: [
      node("c", "source", "느린 원천", { kind: "crawler", crawlerId: slow.id, table: "slow", timeoutSeconds: 60 }),
      node("after", "source", "뒤 원천", { kind: "sample", sample: "customers", table: "after_cancel" }),
    ],
    edges: [{ source: "c", target: "after" }],
  });
  const started = await call(app, `/api/workflows/${wf.id}/run`, "POST", {});
  await new Promise((r) => setTimeout(r, 500));
  const begin = Date.now();
  const cancel = await call(app, `/api/runs/${started.body.runId}/cancel`, "POST", {});
  assert.equal(cancel.status, 202, JSON.stringify((await call(app, `/api/runs/${started.body.runId}`)).body));
  await app.runner.idle();
  assert.ok(Date.now() - begin < 5000, "cancel stops the crawler promptly");
  const run = (await call(app, `/api/runs/${started.body.runId}`)).body;
  assert.equal(run.status, "cancelled");
  assert.equal(statusOf(run, "after").status, "skipped");
  assert.equal((await call(app, `/api/runs/${started.body.runId}/cancel`, "POST", {})).status, 409);
  await app.close();
});

test("sources may depend on other sources; delete with dropData removes tables and graph rows", async () => {
  const app = await testApp();
  await runWorkflow(app);
  const wf = (await call(app, "/api/workflows", "POST", { name: "순서" })).body;
  const saved = await saveWorkflow(app, {
    ...wf,
    nodes: [node("a", "source", "A", { kind: "sample", sample: "customers", table: "first_src" }), node("b", "source", "B", { kind: "sample", sample: "orders", table: "second_src" })],
    edges: [{ source: "a", target: "b" }],
  });
  assert.equal(saved.status, 200);
  const { run } = await runWorkflow(app, wf.id);
  assert.deepEqual(run.nodes.map((n) => n.nodeId), ["a", "b"]);
  const removed = await call(app, "/api/workflows/wf-commerce?dropData=true", "DELETE");
  assert.ok(removed.body.droppedDatasets.includes("mart.product_latest"));
  assert.equal((await call(app, "/api/graph/stats")).body.nodeCount, 0);
  assert.equal(app.store.read().datasets.some((d) => d.id === "mart.product_latest"), false);
  const reuse = await saveWorkflow(app, { ...wf, nodes: [node("c", "source", "C", { kind: "sample", sample: "customers", table: "customers" })], edges: [] });
  assert.equal(reuse.status, 200, "sample table names become available");
  await app.close();
});

test("preview errors are Korean without wrapper SQL; trailing semicolons are accepted; suggest rejects unknown keys", async () => {
  const app = await testApp();
  await runWorkflow(app);
  const wf = app.store.read().workflows[0];
  const ok = await call(app, `/api/workflows/${wf.id}/preview`, "POST", { nodeId: "mart-products", sql: "select * from {{ ref('stg_product_prices') }};" });
  assert.equal(ok.status, 200);
  const typo = await call(app, `/api/workflows/${wf.id}/preview`, "POST", { nodeId: "mart-products", sql: "select skuu from {{ ref('stg_product_prices') }}" });
  assert.match(typo.body.error, /컬럼 "skuu"을\(를\) 찾을 수 없습니다/);
  assert.doesNotMatch(typo.body.error, /tide_query/);
  assert.equal((await call(app, "/api/graph/suggest", "POST", { workflowId: "x" })).status, 400);
  await app.close();
});

test("orphaned crawler processes from a crashed server are killed on start", async () => {
  const { spawn } = await import("node:child_process");
  const { trackCrawlerPids } = await import("../core/crawler.mjs");
  const dir = await mkdtemp(path.join(tmpdir(), "tide-crawler-"));
  await writeFile(path.join(dir, "main.py"), "import time\ntime.sleep(60)\n");
  const child = spawn("python3", ["main.py"], { cwd: dir, detached: true, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 300));
  const pids = await mkdtemp(path.join(tmpdir(), "tide-pids-"));
  await writeFile(path.join(pids, String(child.pid)), dir);
  await writeFile(path.join(pids, "999999"), dir);
  await writeFile(path.join(pids, "1"), "/not/a/crawler/folder");
  const exited = new Promise((resolve) => child.on("exit", resolve));
  assert.deepEqual(await trackCrawlerPids(pids), [child.pid], "only the live crawler with its scratch folder is killed");
  await exited;
  await assert.rejects(readFile(path.join(dir, "main.py")), "the orphaned scratch folder is removed");
  await rm(pids, { recursive: true, force: true });
});

test("queued runs cancel immediately; model names reserve the __tide_ prefix and length", async () => {
  const app = await testApp();
  const slow = (await call(app, "/api/crawlers", "POST", { name: "대기용", code: "import time\ntime.sleep(20)\nprint('[]')" })).body;
  const first = (await call(app, "/api/workflows", "POST", { name: "먼저" })).body;
  await saveWorkflow(app, { ...first, nodes: [node("c", "source", "느림", { kind: "crawler", crawlerId: slow.id, table: "slow_first" })], edges: [] });
  const running = (await call(app, `/api/workflows/${first.id}/run`, "POST", {})).body;
  const queued = (await call(app, "/api/workflows/wf-commerce/run", "POST", {})).body;
  assert.equal((await call(app, `/api/runs/${queued.runId}/cancel`, "POST", {})).status, 202);
  assert.equal((await call(app, `/api/runs/${queued.runId}`)).body.status, "cancelled");
  await call(app, `/api/runs/${running.runId}/cancel`, "POST", {});
  await app.runner.idle();
  assert.equal((await call(app, `/api/runs/${queued.runId}`)).body.status, "cancelled");
  const wf = (await call(app, "/api/workflows", "POST", { name: "이름" })).body;
  const src = node("s", "source", "원천", { kind: "sample", sample: "customers", table: "people_names" });
  for (const name of ["__tide_x", "m".repeat(57)]) {
    const res = await saveWorkflow(app, { ...wf, nodes: [src, node("m", "model", "모델", { name, layer: "mart", sql: "select * from {{ source('people_names') }}" })], edges: [{ source: "s", target: "m" }] });
    assert.equal(res.status, 400, name);
  }
  await app.close();
});

test("HTTP requests vet the IP inside the socket lookup (no second DNS resolution to rebind)", async (t) => {
  const { httpRequest } = await import("../core/connectors.mjs");
  const server = http.createServer((req, res) => res.end("[]"));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const url = `http://localhost:${server.address().port}/`;
  await assert.rejects(httpRequest(url), /사설 네트워크 주소/);
  process.env.TIDE_ALLOW_PRIVATE_NETWORK = "1";
  t.after(() => delete process.env.TIDE_ALLOW_PRIVATE_NETWORK);
  assert.equal((await httpRequest(url)).status, 200);
});
