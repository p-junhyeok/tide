import { SOURCE_KINDS, loadSource, describeOrigin } from "./connectors.mjs";
import { SAMPLES } from "./samples.mjs";
import { IDENT, tableRef, friendlySqlError } from "./warehouse.mjs";
import { buildGraph, validateGraphConfig } from "./graph.mjs";

export const NODE_TYPES = ["source", "model", "graph"];
export const TEST_TYPES = ["not_null", "unique", "accepted_values", "min_rows"];
const REF = /\{\{\s*(ref|source)\(\s*['"]([^'"]+)['"]\s*\)\s*\}\}/g;
const now = () => new Date().toISOString();
const uid = (prefix) => `${prefix}-${crypto.randomUUID()}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function outputOf(node) {
  if (node.type === "source") return `raw.${node.config?.table}`;
  if (node.type === "model") return `${node.config?.layer}.${node.config?.name}`;
  return null;
}

export function sqlDependencies(sql) {
  return [...String(sql ?? "").matchAll(REF)].map(([, fn, name]) => ({ fn, name }));
}

export function compileSql(sql, resolveModel) {
  return String(sql).trim().replace(/;+\s*$/, "").replace(REF, (_, fn, name) => {
    if (!IDENT.test(name)) throw new Error(`${fn}('${name}'): 이름은 영문 소문자·숫자·밑줄만 사용할 수 있습니다.`);
    if (fn === "source") return tableRef(`raw.${name}`);
    const id = resolveModel(name);
    if (!id) throw new Error(`ref('${name}'): 같은 이름의 모델을 찾을 수 없습니다.`);
    return tableRef(id);
  });
}

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function validateNodeConfig(node) {
  const c = node.config;
  const where = `${node.label}:`;
  if (node.type === "source") {
    check(SOURCE_KINDS.includes(c.kind), `${where} 지원하지 않는 원천 종류입니다.`);
    check(IDENT.test(c.table ?? ""), `${where} 적재할 테이블 이름은 영문 소문자·숫자·밑줄(예: orders)로 입력하세요.`);
    check([undefined, "replace", "append"].includes(c.mode), `${where} 적재 방식은 replace 또는 append입니다.`);
    if (c.kind === "sample") check(SAMPLES[c.sample], `${where} 샘플 데이터를 선택하세요.`);
    if (c.kind === "file" || c.kind === "sqlite") check(typeof c.uploadId === "string" && c.uploadId, `${where} 파일을 업로드하세요.`);
    if (c.kind === "sqlite") check(typeof c.sourceTable === "string" && c.sourceTable.trim(), `${where} 읽을 SQLite 테이블 이름을 입력하세요.`);
    if (c.kind === "http") check(typeof c.url === "string" && c.url.trim(), `${where} HTTP API 주소를 입력하세요.`);
    if (c.kind === "postgres" || c.kind === "mysql") {
      check(typeof c.connectionId === "string" && c.connectionId, `${where} 데이터베이스 연결을 선택하세요.`);
      check(
        (typeof c.sourceTable === "string" && c.sourceTable.trim()) || (typeof c.query === "string" && c.query.trim()),
        `${where} 읽을 테이블 또는 SQL 질의를 입력하세요.`,
      );
    }
    if (c.kind === "crawler") {
      check(typeof c.crawlerId === "string" && c.crawlerId, `${where} 실행할 크롤러를 선택하세요.`);
      check(c.params == null || (typeof c.params === "object" && !Array.isArray(c.params)), `${where} 크롤러 파라미터는 JSON 객체여야 합니다.`);
      check(c.timeoutSeconds == null || (Number.isInteger(c.timeoutSeconds) && c.timeoutSeconds >= 1 && c.timeoutSeconds <= 3600), `${where} 시간 제한은 1~3600초입니다.`);
    }
  } else if (node.type === "model") {
    check(IDENT.test(c.name ?? "") && c.name.length <= 56, `${where} 모델 이름은 영문 소문자·숫자·밑줄로 56자 이하(예: stg_orders)로 입력하세요.`);
    check(!c.name.startsWith("__tide_"), `${where} '__tide_'로 시작하는 이름은 Tide 내부용입니다.`);
    check(["staging", "mart"].includes(c.layer), `${where} 계층은 staging 또는 mart입니다.`);
    check([undefined, "table", "view"].includes(c.materialized), `${where} 구체화 방식은 table 또는 view입니다.`);
    check(typeof c.sql === "string" && c.sql.trim() && c.sql.length <= 20000, `${where} SELECT SQL을 입력하세요.`);
    check(c.tests == null || Array.isArray(c.tests), `${where} 테스트 목록이 올바르지 않습니다.`);
    for (const t of c.tests ?? []) {
      check(TEST_TYPES.includes(t?.type), `${where} 지원하지 않는 테스트입니다: ${t?.type}`);
      if (t.type === "min_rows") check(Number.isInteger(t.min) && t.min >= 0, `${where} min_rows에는 0 이상의 정수가 필요합니다.`);
      else check(typeof t.column === "string" && t.column.trim(), `${where} ${t.type} 테스트에 컬럼을 입력하세요.`);
      if (t.type === "accepted_values") check(Array.isArray(t.values) && t.values.length, `${where} 허용 값을 하나 이상 입력하세요.`);
    }
    check(c.columns == null || Array.isArray(c.columns), `${where} 컬럼 설명 목록이 올바르지 않습니다.`);
    for (const column of c.columns ?? [])
      check(
        typeof column?.name === "string" && column.name &&
          (column.description == null || typeof column.description === "string") &&
          (column.synonyms == null || (Array.isArray(column.synonyms) && column.synonyms.every((s) => typeof s === "string"))),
        `${where} 컬럼 설명은 name, description, synonyms(문자열 배열)로 입력하세요.`,
      );
  } else validateGraphConfig(node);
}

function checkEntityNames(node, externalEntities) {
  for (const e of node.config.entities ?? [])
    check(!externalEntities.has(e.name), `${node.label}: 엔티티 이름 '${e.name}'은 다른 워크플로 '${externalEntities.get(e.name)}'의 그래프에서 사용 중입니다. 다른 이름을 쓰세요. 샘플과 겹친다면 샘플 워크플로를 '테이블과 지식 그래프 데이터도 함께 삭제'로 지우세요.`);
}

// external: Map<datasetId, workflowName> produced by OTHER workflows; externalModels: Map<modelName, datasetId>.
export function validateWorkflow(workflow, { external = new Map(), externalModels = new Map(), externalEntities = new Map() } = {}) {
  check(
    workflow && typeof workflow.id === "string" && workflow.id &&
      typeof workflow.name === "string" && workflow.name.trim() && workflow.name.length <= 120,
    "워크플로 ID와 이름(120자 이하)이 필요합니다.",
  );
  check(Array.isArray(workflow.nodes) && workflow.nodes.length <= 50 && Array.isArray(workflow.edges), "워크플로에는 0~50개의 작업과 연결 목록이 필요합니다.");
  const nodes = new Map();
  const outputs = new Map();
  const models = new Map();
  for (const node of workflow.nodes) {
    check(node && typeof node.id === "string" && node.id && !nodes.has(node.id), "작업 ID는 비어 있지 않고 서로 달라야 합니다.");
    check(NODE_TYPES.includes(node.type), `지원하지 않는 작업 유형입니다: ${node.type}`);
    check(typeof node.label === "string" && node.label.trim() && node.label.length <= 120, "작업 이름은 1~120자로 입력하세요.");
    check(Number.isFinite(node.x) && Number.isFinite(node.y), "작업 위치가 올바르지 않습니다.");
    check(node.config && typeof node.config === "object" && !Array.isArray(node.config), `${node.label}: 작업 설정이 필요합니다.`);
    check(node.retries == null || (Number.isInteger(node.retries) && node.retries >= 0 && node.retries <= 3), `${node.label}: 재시도는 0~3회입니다.`);
    validateNodeConfig(node);
    if (node.type === "graph") checkEntityNames(node, externalEntities);
    const output = outputOf(node);
    if (output) {
      check(!outputs.has(output), `${output} 테이블을 두 작업이 만들고 있습니다. 이름을 바꾸세요.`);
      check(!external.has(output), `${output} 테이블은 다른 워크플로 '${external.get(output)}'가 만들고 있습니다. 이름을 바꾸세요. 샘플과 겹친다면 샘플 워크플로를 '테이블과 지식 그래프 데이터도 함께 삭제'로 지우세요.`);
      outputs.set(output, node.id);
    }
    if (node.type === "model") {
      check(!models.has(node.config.name), `모델 이름 '${node.config.name}'이 중복됩니다.`);
      check(!externalModels.has(node.config.name), `모델 이름 '${node.config.name}'은 다른 워크플로에서 사용 중입니다. 샘플과 겹친다면 샘플 워크플로를 '테이블과 지식 그래프 데이터도 함께 삭제'로 지우세요.`);
      models.set(node.config.name, output);
    }
    nodes.set(node.id, node);
  }
  check(workflow.nodes.filter((node) => node.type === "graph").length <= 1, "그래프 작업은 워크플로당 하나만 둘 수 있습니다.");
  const parents = new Map([...nodes.keys()].map((id) => [id, []]));
  const children = new Map([...nodes.keys()].map((id) => [id, []]));
  const seen = new Set();
  for (const edge of workflow.edges) {
    check(edge && nodes.has(edge.source) && nodes.has(edge.target), "연결 대상 작업을 찾을 수 없습니다.");
    check(edge.source !== edge.target, "작업을 자기 자신에 연결할 수 없습니다.");
    const key = `${edge.source}:${edge.target}`;
    check(!seen.has(key), "중복된 연결이 있습니다.");
    seen.add(key);
    parents.get(edge.target).push(edge.source);
    children.get(edge.source).push(edge.target);
  }
  const indegree = new Map([...parents].map(([id, list]) => [id, list.length]));
  const queue = [...indegree].filter(([, n]) => n === 0).map(([id]) => id);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(nodes.get(id));
    for (const target of children.get(id)) {
      indegree.set(target, indegree.get(target) - 1);
      if (!indegree.get(target)) queue.push(target);
    }
  }
  check(order.length === nodes.size, "순환 연결은 실행할 수 없습니다. 작업 순서를 확인하세요.");
  const ancestors = (id, acc = new Set()) => {
    for (const parent of parents.get(id)) if (!acc.has(parent)) ancestors(parent, acc.add(parent));
    return acc;
  };
  for (const node of order) {
    const up = ancestors(node.id);
    const reachable = (datasetId) => (outputs.has(datasetId) && up.has(outputs.get(datasetId))) || external.has(datasetId);
    if (node.type === "model") {
      for (const dep of sqlDependencies(node.config.sql)) {
        const id = dep.fn === "source" ? `raw.${dep.name}` : (models.get(dep.name) ?? externalModels.get(dep.name));
        check(id, `${node.label}: ref('${dep.name}')에 해당하는 모델이 없습니다.`);
        check(
          reachable(id),
          `${node.label}: ${dep.fn}('${dep.name}')를 쓰려면 ${outputs.has(id) ? `'${nodes.get(outputs.get(id)).label}' 작업을 이 작업 앞에 연결하세요` : "해당 테이블을 만드는 원천이 필요합니다"}.`,
        );
      }
    }
    if (node.type === "graph") {
      for (const datasetId of new Set([...node.config.entities, ...(node.config.relations ?? [])].map((e) => e.model)))
        check(
          reachable(datasetId) || (!outputs.has(datasetId) && /^(raw|staging|mart)\./.test(datasetId)),
          `${node.label}: ${datasetId}를 만드는 작업을 그래프 작업 앞에 연결하세요.`,
        );
    }
  }
  return { order, parents, children, models };
}

function descendants(children, id, acc = new Set()) {
  for (const child of children.get(id)) if (!acc.has(child)) descendants(children, child, acc.add(child));
  return acc;
}

function mergeColumnDocs(columns, docs = []) {
  const byName = new Map(docs.map((d) => [d.name, d]));
  return columns.map((column) => ({
    ...column,
    ...(byName.get(column.name)?.description ? { description: byName.get(column.name).description } : {}),
    ...(byName.get(column.name)?.synonyms?.length ? { synonyms: byName.get(column.name).synonyms } : {}),
  }));
}

export function resolverFor(models, externalModels) {
  return (name) => models.get(name) ?? externalModels.get(name);
}

// ctx: {warehouse, connections, secrets, crawlers, uploads, uploadsDir, external, externalModels}
// hooks.onProgress(run) is awaited after every node so callers can persist live progress.
export async function executeWorkflow(workflow, ctx, { trigger = "manual", runId = uid("run"), onProgress = async () => {} } = {}) {
  const { order, children, models } = validateWorkflow(workflow, ctx);
  const startedAt = now();
  const start = performance.now();
  const run = {
    id: runId,
    workflowId: workflow.id,
    workflowName: workflow.name,
    trigger,
    status: "running",
    startedAt,
    finishedAt: null,
    durationMs: 0,
    nodes: order.map((node) => ({
      nodeId: node.id,
      label: node.label,
      type: node.type,
      status: "pending",
      attempts: 0,
      startedAt: null,
      finishedAt: null,
      outputRows: 0,
      datasetId: outputOf(node),
      logs: [],
    })),
    workflowSnapshot: structuredClone(workflow),
    summary: {},
  };
  const datasets = [];
  const skipped = new Set();
  const resolve = resolverFor(models, ctx.externalModels ?? new Map());
  await onProgress(run);
  const cancelled = () => ctx.signal?.aborted;
  for (const node of order) {
    const entry = run.nodes.find((item) => item.nodeId === node.id);
    if (cancelled()) {
      entry.status = "skipped";
      entry.logs.push("사용자가 실행을 취소해 실행하지 않았습니다.");
      continue;
    }
    if (skipped.has(node.id)) {
      entry.status = "skipped";
      entry.logs.push(`앞 단계 작업(${run.nodes.filter((n) => n.status === "failed").map((n) => n.label).join(", ")})이 실패해 실행하지 않았습니다.`);
      await onProgress(run);
      continue;
    }
    entry.status = "running";
    entry.startedAt = now();
    await onProgress(run);
    const log = (message) => entry.logs.push(message);
    const maxAttempts = (node.retries ?? 0) + 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      entry.attempts = attempt;
      if (attempt > 1) {
        log(`재시도 ${attempt - 1}/${maxAttempts - 1}회를 2초 뒤 시작합니다.`);
        await sleep(ctx.retryDelayMs ?? 2000);
        if (cancelled()) {
          entry.status = "skipped";
          log("사용자가 실행을 취소해 재시도하지 않았습니다.");
          break;
        }
      }
      try {
        if (node.type === "source") {
          const info = await loadSource(node, ctx, log);
          log(`${info.id}에 ${info.rowCount.toLocaleString()}건을 ${node.config.mode === "append" ? "추가" : "적재"}했습니다.`);
          entry.outputRows = info.rowCount;
          datasets.push({ ...info, layer: "raw", origin: describeOrigin(node, ctx), upstream: [] });
        } else if (node.type === "model") {
          const sql = compileSql(node.config.sql, resolve);
          const refs = await ctx.warehouse.assertSelectOnly(sql);
          const id = outputOf(node);
          const asView = node.config.materialized === "view";
          // Tables are written to a staging name, tested, then swapped in, so a failing
          // test never replaces the last good table (write-audit-publish).
          const staged = asView ? id : `${node.config.layer}.__tide_${node.config.name}`;
          let built;
          try {
            built = await ctx.warehouse.materialize(staged, sql, asView ? "view" : "table");
          } catch (error) {
            throw Object.assign(new Error(friendlySqlError(error)), { noRetry: true });
          }
          log(`${id} ${asView ? "뷰를" : "테이블을"} 만들었습니다. (${built.rowCount.toLocaleString()}건)`);
          const tests = await ctx.warehouse.runTests(staged, node.config.tests);
          for (const t of tests) log(`테스트 ${t.test}: ${t.status === "passed" ? "통과" : `실패 ${t.failures}건`}`);
          entry.tests = tests;
          const failed = tests.filter((t) => t.status === "failed");
          if (failed.length) {
            if (!asView) {
              await ctx.warehouse.drop(staged);
              log(`테스트를 통과하지 못해 새 결과를 버렸습니다.${(await ctx.warehouse.tableInfo(id)) ? ` 기존 ${id}는 그대로 유지합니다.` : ""}`);
            }
            throw Object.assign(new Error(`데이터 테스트 ${failed.length}개 실패: ${failed.map((t) => t.test).join(", ")}`), { noRetry: true });
          }
          const info = asView ? built : await ctx.warehouse.publish(staged, id);
          entry.outputRows = info.rowCount;
          datasets.push({
            ...info,
            columns: mergeColumnDocs(info.columns, node.config.columns),
            layer: node.config.layer,
            description: node.config.description ?? "",
            upstream: refs,
            tests,
          });
        } else {
          const result = await buildGraph(node, { ...ctx, workflowId: workflow.id, runId: run.id }, log);
          entry.outputRows = result.nodeCount;
          entry.graph = result;
          for (const info of result.datasets) datasets.push(info);
        }
        entry.status = "succeeded";
        break;
      } catch (error) {
        log(error.message);
        // Retrying bad credentials only burns attempts and can lock the account.
        const permanent = error.noRetry || error.kind === "cancelled" || /password authentication failed|Access denied|HTTP 401|HTTP 403|인증/i.test(error.message);
        if (attempt === maxAttempts || permanent) {
          entry.status = "failed";
          entry.error = error.message;
          for (const id of descendants(children, node.id)) skipped.add(id);
          break;
        }
      }
    }
    entry.finishedAt = now();
    await onProgress(run);
  }
  const stoppedByCancel = cancelled() && run.nodes.some((n) => n.status !== "succeeded");
  run.status = stoppedByCancel ? "cancelled" : run.nodes.some((n) => n.status === "failed") ? "failed" : "succeeded";
  const firstFailure = run.nodes.find((n) => n.status === "failed");
  run.error = stoppedByCancel ? "사용자가 실행을 취소했습니다." : firstFailure ? `${firstFailure.label}: ${firstFailure.error}` : null;
  run.finishedAt = now();
  run.durationMs = Math.max(1, Math.round(performance.now() - start));
  run.summary = {
    nodesSucceeded: run.nodes.filter((n) => n.status === "succeeded").length,
    nodesFailed: run.nodes.filter((n) => n.status === "failed").length,
    nodesSkipped: run.nodes.filter((n) => n.status === "skipped").length,
    datasetsUpdated: datasets.length,
    rowsLoaded: run.nodes.filter((n) => n.type === "source").reduce((sum, n) => sum + n.outputRows, 0),
  };
  const timestamp = now();
  return {
    run,
    datasets: datasets.map((info) => ({ ...info, workflowId: workflow.id, runId: run.id, updatedAt: timestamp })),
  };
}

export async function previewModel(sql, { warehouse, resolve, limit = 50 }) {
  const compiled = compileSql(sql, resolve);
  const result = await warehouse.select(compiled, { limit });
  return { ...result, compiledSql: compiled };
}

export function newNode(type, overrides = {}) {
  const defaults = {
    source: { label: "새 원천", config: { kind: "sample", sample: "product_prices", table: "new_source", mode: "replace" } },
    model: {
      label: "새 SQL 모델",
      config: { name: "new_model", layer: "staging", materialized: "table", sql: "select *\nfrom {{ source('new_source') }}", tests: [], columns: [] },
    },
    graph: { label: "지식 그래프", config: { entities: [], relations: [] } },
  }[type];
  return { id: `node-${crypto.randomUUID().slice(0, 8)}`, type, x: 80, y: 80, retries: 0, ...structuredClone(defaults), ...overrides };
}

// Tables and model names owned by every workflow except `excludeId`, for cross-workflow validation.
export function workspaceIndex(state, excludeId) {
  const external = new Map();
  const externalModels = new Map();
  const externalEntities = new Map();
  for (const workflow of state.workflows) {
    if (workflow.id === excludeId) continue;
    for (const node of workflow.nodes) {
      if (node.type === "graph") for (const e of node.config.entities ?? []) externalEntities.set(e.name, workflow.name);
      const output = outputOf(node);
      if (output) external.set(output, workflow.name);
      if (node.type === "model") externalModels.set(node.config.name, output);
    }
  }
  return { external, externalModels, externalEntities };
}
