import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { validateWorkflow, workspaceIndex, previewModel, resolverFor, newNode, outputOf, compileSql } from "../core/workflow.mjs";
import { commerceWorkflow } from "../core/state.mjs";
import { computeNextRun, validateScheduleConfig, recordScheduleResult } from "../core/scheduler.mjs";
import { CONNECTION_TYPES, FILE_FORMATS, assertFetchable, databaseSource, fetchHttpRecords, httpRequest, redactSecrets } from "../core/connectors.mjs";
import { validateCrawler, runCrawler } from "../core/crawler.mjs";
import { suggestGraph, searchEntities, getEntity, subgraph, graphStats, lineageGraph, lineageOf } from "../core/graph.mjs";
import { ask } from "../core/assistant.mjs";
import { PROVIDERS, resolveLlmConfig } from "../core/llm.mjs";
import { SAMPLES } from "../core/samples.mjs";
import { tableRef } from "../core/warehouse.mjs";
import { ConflictError } from "./runner.mjs";

const MAX_JSON = 2 * 1024 * 1024;
const MAX_UPLOAD = 50 * 1024 * 1024;
const now = () => new Date().toISOString();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const notFound = (what) => new HttpError(404, `${what}을(를) 찾을 수 없습니다.`);

const json = (value, status = 200, headers = {}) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
  });

async function readJson(request) {
  if (!request.headers.get("content-type")?.includes("application/json"))
    throw new Error("Content-Type: application/json 형식으로 요청하세요.");
  const reader = request.body?.getReader();
  const chunks = [];
  let size = 0;
  while (reader) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_JSON) {
      await reader.cancel();
      throw new HttpError(413, "요청은 2MB 이하로 보내세요. 큰 데이터는 파일 업로드를 사용하세요.");
    }
    chunks.push(value);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    throw new Error("올바른 JSON 요청을 입력하세요.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("요청 본문은 JSON 객체여야 합니다.");
  return body;
}

const text = (value, max, what) => {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error(`${what}을(를) 1~${max}자로 입력하세요.`);
  return value.trim();
};

function publicConnection(connection, secrets) {
  return { ...connection, hasSecret: Boolean(secrets.connections?.[connection.id] && Object.values(secrets.connections[connection.id]).some(Boolean)) };
}

function validateConnection(body, existing = {}) {
  const type = body.type ?? existing.type;
  if (!CONNECTION_TYPES.includes(type)) throw new Error("연결 유형은 http, postgres, mysql 중 하나입니다.");
  const base = { name: text(body.name ?? existing.name, 120, "연결 이름"), type };
  if (type === "http") {
    const url = text(body.url ?? existing.url, 2048, "API 기본 주소");
    if (/[?&](token|secret|password|api.?key)=/i.test(url) || /\/\/[^/]*@/.test(url)) throw new Error("URL에 비밀 정보를 넣지 말고 인증 설정을 사용하세요.");
    const auth = body.auth ?? existing.auth ?? "none";
    if (!["none", "bearer", "header"].includes(auth)) throw new Error("인증 방식은 none, bearer, header 중 하나입니다.");
    const headerName = auth === "header" ? text(body.headerName ?? existing.headerName, 100, "헤더 이름") : "";
    if (headerName && !/^[A-Za-z0-9-]+$/.test(headerName)) throw new Error("헤더 이름은 영문·숫자·하이픈만 사용할 수 있습니다.");
    return { ...base, url, auth, headerName };
  }
  const port = Number(body.port ?? existing.port ?? (type === "postgres" ? 5432 : 3306));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("포트는 1~65535입니다.");
  const sslmode = type === "postgres" ? (body.sslmode ?? existing.sslmode ?? "prefer") : undefined;
  if (sslmode && !["disable", "prefer", "require"].includes(sslmode)) throw new Error("sslmode는 disable, prefer, require 중 하나입니다.");
  return {
    ...base,
    host: text(body.host ?? existing.host, 255, "호스트"),
    port,
    database: text(body.database ?? existing.database, 255, "데이터베이스 이름"),
    user: text(body.user ?? existing.user, 255, "사용자"),
    ...(sslmode ? { sslmode } : {}),
  };
}

function secretPatch(body) {
  const secret = body.secret;
  if (secret == null) return null;
  if (typeof secret !== "object" || Array.isArray(secret)) throw new Error("secret은 객체여야 합니다.");
  const out = {};
  for (const key of ["token", "password"])
    if (secret[key] != null) {
      if (typeof secret[key] !== "string" || secret[key].length > 4096) throw new Error(`${key}는 4,096자 이하 문자열입니다.`);
      out[key] = secret[key];
    }
  return out;
}

function publicState(state, app, secrets) {
  return {
    ...state,
    connections: state.connections.map((c) => publicConnection(c, secrets)),
    crawlers: state.crawlers.map(({ versions, ...crawler }) => ({ ...crawler, versions: versions.map(({ version, savedAt }) => ({ version, savedAt })) })),
    capabilities: {
      python: app.python,
      samples: Object.fromEntries(Object.entries(SAMPLES).map(([key, value]) => [key, value.label])),
      llm: llmSummary(state, secrets),
      allowPrivateNetwork: process.env.TIDE_ALLOW_PRIVATE_NETWORK === "1",
      version: app.version,
    },
  };
}

function llmSummary(state, secrets) {
  const config = resolveLlmConfig(state.settings?.llm, secrets.llm);
  return {
    provider: config.provider,
    model: config.model,
    baseUrl: config.baseUrl,
    ready: config.ready,
    missing: config.missing,
    envOverride: Boolean(process.env.TIDE_LLM_PROVIDER || process.env.TIDE_LLM_MODEL),
    hasApiKey: { anthropic: Boolean(process.env.ANTHROPIC_API_KEY || secrets.llm?.anthropicApiKey), openai: Boolean(process.env.OPENAI_API_KEY || secrets.llm?.openaiApiKey) },
  };
}

export async function askWith(app, question, options = {}) {
  const state = app.store.read();
  const secrets = await app.secrets.read();
  return ask(question, { warehouse: app.warehouse, getState: () => app.store.read() }, {
    ...options,
    llm: resolveLlmConfig(state.settings?.llm, secrets.llm),
    fetch: app.llmFetch,
  });
}

function toCsv(columns, rows) {
  const cell = (value) => {
    if (value == null) return "";
    const s = typeof value === "object" ? JSON.stringify(value) : String(value);
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [columns.map((c) => cell(c.name)).join(","), ...rows.map((row) => columns.map((c) => cell(row[c.name])).join(","))].join("\n");
}

const routes = [];
const route = (method, pattern, handler) => routes.push({ method, pattern, handler });

route("GET", /^\/api\/state$/, async ({ app }) => json(publicState(app.store.read(), app, await app.secrets.read())));

route("GET", /^\/api\/export$/, async ({ app }) => {
  const state = app.store.read();
  return json({ version: state.version, exportedAt: now(), ...state }, 200, { "Content-Disposition": 'attachment; filename="tide-workspace.json"' });
});

// Workflows
route("POST", /^\/api\/workflows$/, async ({ app, request }) => {
  const body = await readJson(request);
  const name = body.name == null ? "새 데이터 워크플로" : text(body.name, 120, "워크플로 이름");
  const state = app.store.read();
  let workflow;
  if (body.template === "commerce") {
    if (state.workflows.some((w) => w.id === "wf-commerce")) throw new Error("커머스 샘플 워크플로가 이미 있습니다. 기존 샘플을 사용하세요.");
    workflow = commerceWorkflow();
  } else {
    workflow = { id: `wf-${crypto.randomUUID()}`, name, description: typeof body.description === "string" ? body.description.slice(0, 500) : "", updatedAt: now(), nodes: [], edges: [] };
  }
  await app.store.update((draft) => draft.workflows.push(workflow));
  return json(workflow, 201);
});

route("GET", /^\/api\/node-template\/(source|model|graph)$/, async ({ match }) => json(newNode(match[1])));

route("PUT", /^\/api\/workflows\/([^/]+)$/, async ({ app, request, match }) => {
  const body = await readJson(request);
  const state = app.store.read();
  if (!state.workflows.some((w) => w.id === match[1])) throw notFound("워크플로");
  const workflow = {
    id: match[1],
    name: body.name,
    description: typeof body.description === "string" ? body.description.slice(0, 500) : "",
    nodes: body.nodes,
    edges: body.edges,
    updatedAt: now(),
  };
  const index = workspaceIndex(state, match[1]);
  const { models } = validateWorkflow(workflow, index);
  const resolve = resolverFor(models, index.externalModels);
  for (const node of workflow.nodes.filter((n) => n.type === "model")) {
    try {
      await app.warehouse.assertSelectOnly(compileSql(node.config.sql, resolve));
    } catch (error) {
      throw new Error(`${node.label}: ${error.message}`);
    }
  }
  await app.store.update((draft) => {
    // Re-validate against the latest state so two concurrent saves cannot both claim one table name.
    validateWorkflow(workflow, workspaceIndex(draft, match[1]));
    const index = draft.workflows.findIndex((w) => w.id === match[1]);
    if (index < 0) throw notFound("워크플로");
    draft.workflows[index] = workflow;
  });
  return json(workflow);
});

// ?dropData=true also drops the workflow's tables, graph rows and dataset metadata.
route("DELETE", /^\/api\/workflows\/([^/]+)$/, async ({ app, match, url }) => {
  if (app.runner.isActive(match[1])) throw new HttpError(409, "실행 중인 워크플로는 삭제할 수 없습니다.");
  const state = app.store.read();
  const workflow = state.workflows.find((w) => w.id === match[1]);
  if (!workflow) throw notFound("워크플로");
  if (state.schedules.some((s) => s.workflowId === match[1])) throw new Error("이 워크플로를 실행하는 스케줄을 먼저 삭제하세요.");
  const tables = workflow.nodes.map(outputOf).filter(Boolean);
  const dropData = url.searchParams.get("dropData") === "true";
  if (dropData && app.runner.busy()) throw new HttpError(409, "실행 중인 작업이 있어 데이터를 지울 수 없습니다. 실행이 끝난 뒤 다시 시도하세요.");
  if (dropData) {
    for (const id of tables) await app.warehouse.drop(id);
    if (await app.warehouse.tableInfo("graph.nodes")) {
      await app.warehouse.run("DELETE FROM graph.edges WHERE workflow_id = ?", [workflow.id]);
      await app.warehouse.run("DELETE FROM graph.nodes WHERE workflow_id = ?", [workflow.id]);
    }
  }
  await app.store.update((draft) => {
    draft.workflows = draft.workflows.filter((w) => w.id !== match[1]);
    if (dropData) draft.datasets = draft.datasets.filter((d) => !tables.includes(d.id));
  });
  return json({ deleted: true, droppedDatasets: dropData ? tables : [], keptDatasets: dropData ? [] : tables });
});

route("POST", /^\/api\/workflows\/([^/]+)\/run$/, async ({ app, match, url }) => {
  let started;
  try {
    started = await app.runner.start(match[1], { trigger: "manual" });
  } catch (error) {
    if (error instanceof ConflictError) throw new HttpError(409, error.message);
    throw error;
  }
  if (url.searchParams.get("wait") === "true") return json(await started.done);
  return json({ runId: started.runId, status: "queued" }, 202);
});

route("POST", /^\/api\/workflows\/([^/]+)\/preview$/, async ({ app, request, match }) => {
  const body = await readJson(request);
  const state = app.store.read();
  const workflow = state.workflows.find((w) => w.id === match[1]);
  if (!workflow) throw notFound("워크플로");
  const draft = Array.isArray(body.nodes) ? { ...workflow, nodes: body.nodes, edges: body.edges ?? workflow.edges } : workflow;
  const { models } = validateWorkflow(draft, workspaceIndex(state, match[1]));
  const node = draft.nodes.find((n) => n.id === body.nodeId);
  if (!node || node.type !== "model") throw new Error("미리보기는 SQL 모델 작업에서만 할 수 있습니다.");
  const resolve = resolverFor(models, workspaceIndex(state, match[1]).externalModels);
  try {
    return json(await previewModel(typeof body.sql === "string" ? body.sql : node.config.sql, { warehouse: app.warehouse, resolve, limit: 50 }));
  } catch (error) {
    if (/does not exist/.test(error.message))
      throw new Error(`참조한 테이블이 아직 없습니다. 앞 단계 작업을 먼저 실행하세요. (${error.message.split("\n")[0]})`);
    throw error;
  }
});

route("POST", /^\/api\/runs\/([^/]+)\/cancel$/, async ({ app, match }) => {
  const run = app.store.read().runs.find((r) => r.id === match[1]);
  if (!run) throw notFound("실행 기록");
  if (!(await app.runner.cancel(run.id))) throw new HttpError(409, "이미 끝난 실행은 취소할 수 없습니다.");
  return json({ cancelling: true, runId: run.id }, 202);
});

route("GET", /^\/api\/runs\/([^/]+)$/, async ({ app, match }) => {
  const run = app.store.read().runs.find((r) => r.id === match[1]);
  if (!run) throw notFound("실행 기록");
  return json(run);
});

// Schedules
route("POST", /^\/api\/schedules$/, async ({ app, request }) => {
  const config = validateScheduleConfig(await readJson(request));
  if (!app.store.read().workflows.some((w) => w.id === config.workflowId)) throw notFound("실행할 워크플로");
  const timestamp = now();
  const schedule = {
    id: `schedule-${crypto.randomUUID()}`,
    ...config,
    createdAt: timestamp,
    updatedAt: timestamp,
    nextRunAt: computeNextRun(config, timestamp),
    lastRunAt: null,
    lastRunId: null,
    lastError: null,
  };
  await app.store.update((draft) => draft.schedules.push(schedule));
  return json(schedule, 201);
});

route("PUT", /^\/api\/schedules\/([^/]+)$/, async ({ app, request, match }) => {
  const body = await readJson(request);
  const updated = await app.store.update((draft) => {
    const schedule = draft.schedules.find((s) => s.id === match[1]);
    if (!schedule) throw notFound("예약");
    const config = validateScheduleConfig({
      ...schedule,
      ...Object.fromEntries(Object.entries(body).filter(([key]) => ["name", "workflowId", "frequency", "time", "daysOfWeek", "timezone", "enabled"].includes(key))),
    });
    if (!draft.workflows.some((w) => w.id === config.workflowId)) throw notFound("실행할 워크플로");
    const changed =
      ["frequency", "time", "timezone", "enabled"].some((key) => config[key] !== schedule[key]) ||
      JSON.stringify(config.daysOfWeek) !== JSON.stringify(schedule.daysOfWeek);
    Object.assign(schedule, config, { updatedAt: now() });
    if (changed) schedule.nextRunAt = computeNextRun(schedule);
    return schedule;
  });
  return json(updated);
});

route("POST", /^\/api\/schedules\/([^/]+)\/toggle$/, async ({ app, request, match }) => {
  const body = await readJson(request);
  if (typeof body.enabled !== "boolean") throw new Error("활성화 여부를 true 또는 false로 입력하세요.");
  const updated = await app.store.update((draft) => {
    const schedule = draft.schedules.find((s) => s.id === match[1]);
    if (!schedule) throw notFound("예약");
    schedule.enabled = body.enabled;
    schedule.updatedAt = now();
    schedule.nextRunAt = computeNextRun(schedule);
    return schedule;
  });
  return json(updated);
});

route("POST", /^\/api\/schedules\/([^/]+)\/run-now$/, async ({ app, match, url }) => {
  const schedule = app.store.read().schedules.find((s) => s.id === match[1]);
  if (!schedule) throw notFound("예약");
  let started;
  try {
    started = await app.runner.start(schedule.workflowId, { trigger: "schedule-test", scheduleId: schedule.id });
  } catch (error) {
    await recordScheduleResult(app.store, schedule.id, null, error);
    if (error instanceof ConflictError) throw new HttpError(409, error.message);
    throw error;
  }
  const finished = started.done.then(async (result) => {
    await recordScheduleResult(app.store, schedule.id, result, null);
    return result;
  });
  finished.catch((error) => console.error("즉시 실행 결과 기록 실패:", error.message));
  if (url.searchParams.get("wait") === "true") {
    const result = await finished;
    return json({ ...result, schedule: app.store.read().schedules.find((s) => s.id === schedule.id) });
  }
  return json({ runId: started.runId, status: "queued" }, 202);
});

route("DELETE", /^\/api\/schedules\/([^/]+)$/, async ({ app, match }) => {
  await app.store.update((draft) => {
    if (!draft.schedules.some((s) => s.id === match[1])) throw notFound("예약");
    draft.schedules = draft.schedules.filter((s) => s.id !== match[1]);
  });
  return json({ deleted: true });
});

// Datasets & SQL
route("GET", /^\/api\/datasets\/([^/]+)\/preview$/, async ({ app, match, url }) => {
  const id = decodeURIComponent(match[1]);
  const info = await app.warehouse.tableInfo(id);
  if (!info) throw notFound("데이터셋");
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 50, 1), 500);
  const { rows, columns } = await app.warehouse.query(`SELECT * FROM ${tableRef(id)} LIMIT ${limit}`);
  return json({ ...info, columns, rows, metadata: app.store.read().datasets.find((d) => d.id === id) ?? null });
});

route("GET", /^\/api\/datasets\/([^/]+)\/csv$/, async ({ app, match }) => {
  const id = decodeURIComponent(match[1]);
  if (!(await app.warehouse.tableInfo(id))) throw notFound("데이터셋");
  const { rows, columns } = await app.warehouse.query(`SELECT * FROM ${tableRef(id)} LIMIT 200000`);
  return new Response(`﻿${toCsv(columns, rows)}`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${id}.csv"`, "Cache-Control": "no-store" },
  });
});

route("POST", /^\/api\/query$/, async ({ app, request }) => {
  const body = await readJson(request);
  return json(await app.warehouse.select(body.sql, { limit: body.limit ?? 200 }));
});

// Uploads (raw body)
route("POST", /^\/api\/uploads$/, async ({ app, request, url }) => {
  const name = text(url.searchParams.get("name") ?? "", 200, "파일 이름").replace(/[/\\\u0000-\u001f\u007f]/g, "_");
  const ext = path.extname(name).slice(1).toLowerCase();
  const format = { ndjson: "jsonl", db: "sqlite", sqlite3: "sqlite" }[ext] ?? ext;
  if (!FILE_FORMATS.includes(format)) throw new Error("CSV, JSON, JSONL, Parquet, SQLite(.db/.sqlite) 파일만 업로드할 수 있습니다.");
  const id = `upload-${crypto.randomUUID()}`;
  const file = `${id}.${format}`;
  const target = path.join(app.uploadsDir, file);
  let size = 0;
  const limiter = new TransformStream({
    transform(chunk, controller) {
      size += chunk.byteLength;
      if (size > MAX_UPLOAD) controller.error(new HttpError(413, "파일은 50MB 이하만 업로드할 수 있습니다."));
      else controller.enqueue(chunk);
    },
  });
  if (!request.body) throw new Error("업로드할 파일 내용이 없습니다.");
  try {
    await pipeline(Readable.fromWeb(request.body.pipeThrough(limiter)), createWriteStream(target, { mode: 0o600 }));
  } catch (error) {
    await rm(target, { force: true });
    throw error;
  }
  if (!size) {
    await rm(target, { force: true });
    throw new Error("빈 파일은 업로드할 수 없습니다.");
  }
  const upload = { id, name, format, size, file, createdAt: now() };
  await app.store.update((draft) => draft.uploads.push(upload));
  return json(upload, 201);
});

route("DELETE", /^\/api\/uploads\/([^/]+)$/, async ({ app, match }) => {
  const state = app.store.read();
  const upload = state.uploads.find((u) => u.id === match[1]);
  if (!upload) throw notFound("업로드 파일");
  const users = state.workflows.filter((w) => w.nodes.some((n) => n.config?.uploadId === upload.id));
  if (users.length) throw new Error(`'${users[0].name}' 워크플로가 이 파일을 사용하고 있습니다.`);
  await rm(path.join(app.uploadsDir, upload.file), { force: true });
  await app.store.update((draft) => {
    draft.uploads = draft.uploads.filter((u) => u.id !== upload.id);
  });
  return json({ deleted: true });
});

// Connections
route("POST", /^\/api\/connections$/, async ({ app, request }) => {
  const body = await readJson(request);
  const connection = { id: `conn-${crypto.randomUUID()}`, ...validateConnection(body), status: "configured", createdAt: now() };
  const secret = secretPatch(body);
  if (secret) await app.secrets.update((s) => (s.connections[connection.id] = secret));
  await app.store.update((draft) => draft.connections.push(connection));
  return json(publicConnection(connection, await app.secrets.read()), 201);
});

route("PUT", /^\/api\/connections\/([^/]+)$/, async ({ app, request, match }) => {
  const body = await readJson(request);
  const existing = app.store.read().connections.find((c) => c.id === match[1]);
  if (!existing) throw notFound("연결");
  const updated = { ...existing, ...validateConnection({ ...body, type: existing.type }, existing), updatedAt: now() };
  const secret = secretPatch(body);
  if (secret) await app.secrets.update((s) => (s.connections[existing.id] = { ...s.connections[existing.id], ...secret }));
  await app.store.update((draft) => {
    draft.connections[draft.connections.findIndex((c) => c.id === existing.id)] = updated;
  });
  return json(publicConnection(updated, await app.secrets.read()));
});

route("DELETE", /^\/api\/connections\/([^/]+)$/, async ({ app, match }) => {
  const state = app.store.read();
  if (!state.connections.some((c) => c.id === match[1])) throw notFound("연결");
  const users = state.workflows.filter((w) => w.nodes.some((n) => n.config?.connectionId === match[1]));
  if (users.length) throw new Error(`'${users[0].name}' 워크플로가 이 연결을 사용하고 있습니다.`);
  await app.secrets.update((s) => delete s.connections[match[1]]);
  await app.store.update((draft) => {
    draft.connections = draft.connections.filter((c) => c.id !== match[1]);
  });
  return json({ deleted: true });
});

route("POST", /^\/api\/connections\/([^/]+)\/test$/, async ({ app, request, match }) => {
  const body = request.headers.get("content-type")?.includes("json") ? await readJson(request) : {};
  const connection = app.store.read().connections.find((c) => c.id === match[1]);
  if (!connection) throw notFound("연결");
  const secret = (await app.secrets.read()).connections[connection.id];
  const patch = { checkedAt: now() };
  try {
    if (connection.type === "http") {
      if (body.path) {
        const rows = await fetchHttpRecords({ url: body.path, recordsPath: body.recordsPath }, connection, secret);
        Object.assign(patch, { status: "connected", detail: `${rows.length}건을 읽었습니다.`, sample: rows.slice(0, 5) });
      } else {
        const url = await assertFetchable(connection.url);
        const response = await httpRequest(url, { timeoutMs: 10000 }).catch((error) => {
          if (/이동시켰습니다/.test(error.message)) return { status: 302 };
          throw error;
        });
        Object.assign(patch, { status: response.status < 500 ? "connected" : "failed", detail: `HTTP ${response.status}` });
      }
    } else {
      const tables = await app.warehouse.testDatabase(databaseSource(connection, secret));
      Object.assign(patch, { status: "connected", detail: `테이블 ${tables.length}개를 확인했습니다.`, tables });
    }
    patch.error = null;
  } catch (error) {
    Object.assign(patch, { status: "failed", error: error.name === "TimeoutError" ? "연결 시간이 초과되었습니다." : redactSecrets(error.message.split("\n")[0], secret), detail: null });
  }
  const updated = await app.store.update((draft) => {
    const target = draft.connections.find((c) => c.id === connection.id);
    const { sample, tables, ...persisted } = patch;
    Object.assign(target, persisted);
    return { ...target, ...(sample ? { sample } : {}), ...(tables ? { tables } : {}) };
  });
  return json(publicConnection(updated, await app.secrets.read()));
});

// Crawlers
route("POST", /^\/api\/crawlers$/, async ({ app, request }) => {
  const input = validateCrawler(await readJson(request));
  const timestamp = now();
  const crawler = { id: `crawler-${crypto.randomUUID()}`, ...input, version: 1, versions: [{ version: 1, savedAt: timestamp, code: input.code }], createdAt: timestamp, updatedAt: timestamp };
  await app.store.update((draft) => draft.crawlers.push(crawler));
  return json(crawler, 201);
});

route("PUT", /^\/api\/crawlers\/([^/]+)$/, async ({ app, request, match }) => {
  const input = validateCrawler(await readJson(request));
  const crawler = await app.store.update((draft) => {
    const target = draft.crawlers.find((c) => c.id === match[1]);
    if (!target) throw notFound("크롤러");
    const codeChanged = target.code !== input.code;
    Object.assign(target, input, { updatedAt: now() });
    if (codeChanged) {
      target.version += 1;
      target.versions = [{ version: target.version, savedAt: target.updatedAt, code: input.code }, ...target.versions].slice(0, 20);
    }
    return target;
  });
  return json(crawler);
});

route("GET", /^\/api\/crawlers\/([^/]+)\/versions\/(\d+)$/, async ({ app, match }) => {
  const crawler = app.store.read().crawlers.find((c) => c.id === match[1]);
  const version = crawler?.versions.find((v) => v.version === Number(match[2]));
  if (!version) throw notFound("크롤러 버전");
  return json(version);
});

route("DELETE", /^\/api\/crawlers\/([^/]+)$/, async ({ app, match }) => {
  const state = app.store.read();
  if (!state.crawlers.some((c) => c.id === match[1])) throw notFound("크롤러");
  const users = state.workflows.filter((w) => w.nodes.some((n) => n.config?.crawlerId === match[1]));
  if (users.length) throw new Error(`'${users[0].name}' 워크플로가 이 크롤러를 사용하고 있습니다.`);
  await app.store.update((draft) => {
    draft.crawlers = draft.crawlers.filter((c) => c.id !== match[1]);
  });
  return json({ deleted: true });
});

// /api/crawlers/test-run (unsaved draft, code required) or /api/crawlers/:id/test-run
route("POST", /^\/api\/crawlers\/(?:([^/]+)\/)?test-run$/, async ({ app, request, match }) => {
  const body = await readJson(request);
  const crawler = match[1] ? app.store.read().crawlers.find((c) => c.id === match[1]) : { code: text(body.code, 200000, "Python 코드") };
  if (!crawler) throw notFound("크롤러");
  const started = Date.now();
  try {
    const result = await runCrawler({ code: typeof body.code === "string" ? body.code : crawler.code, params: body.params ?? {}, timeoutSeconds: body.timeoutSeconds ?? 60 });
    let sample;
    let rowCount;
    if (result.kind === "records") {
      sample = result.records.slice(0, 20);
      rowCount = result.records.length;
    } else {
      const reader = { csv: "read_csv_auto", json: "read_json_auto", jsonl: "read_json_auto", parquet: "read_parquet" }[result.format];
      const from = `${reader}('${result.file.replaceAll("'", "''")}')`;
      sample = (await app.warehouse.query(`SELECT * FROM ${from} LIMIT 20`)).rows;
      rowCount = (await app.warehouse.query(`SELECT count(*)::BIGINT AS n FROM ${from}`)).rows[0].n;
    }
    await result.cleanup();
    return json({ status: "succeeded", rowCount, sample, logs: result.logs, durationMs: Date.now() - started });
  } catch (error) {
    return json({ status: "failed", error: error.message, kind: error.kind ?? "error", logs: error.logs ?? [], durationMs: Date.now() - started });
  }
});

// Graph
route("POST", /^\/api\/graph\/suggest$/, async ({ app, request }) => {
  const body = await readJson(request);
  const unknown = Object.keys(body).filter((key) => key !== "tables");
  if (unknown.length) throw new Error(`알 수 없는 항목: ${unknown.join(", ")}. 제안할 테이블은 {"tables": ["mart.x"]}로 지정하세요.`);
  if (body.tables != null && (!Array.isArray(body.tables) || body.tables.some((t) => typeof t !== "string" || !/^(raw|staging|mart)\.[a-z_][a-z0-9_]*$/.test(t))))
    throw new Error('tables는 "mart.테이블" 형식 문자열 배열이어야 합니다.');
  const state = app.store.read();
  const tables = Array.isArray(body.tables) && body.tables.length ? body.tables : state.datasets.filter((d) => d.layer === "mart").map((d) => d.id);
  if (!tables.length) throw new Error("제안할 테이블이 없습니다. SQL 모델로 마트를 먼저 만들고 실행하세요.");
  return json(await suggestGraph(app.warehouse, tables.slice(0, 20)));
});
route("GET", /^\/api\/graph\/stats$/, async ({ app }) => json(await graphStats(app.warehouse)));
route("GET", /^\/api\/graph\/search$/, async ({ app, url }) =>
  json(await searchEntities(app.warehouse, url.searchParams.get("q") ?? "", { entity: url.searchParams.get("entity") || undefined, limit: Number(url.searchParams.get("limit")) || 20 })),
);
route("GET", /^\/api\/graph\/entities\/(.+)$/, async ({ app, match }) => {
  const entity = await getEntity(app.warehouse, decodeURIComponent(match[1]));
  if (!entity) throw notFound("엔티티");
  return json(entity);
});
route("GET", /^\/api\/graph\/subgraph$/, async ({ app, url }) =>
  json(await subgraph(app.warehouse, { ids: url.searchParams.getAll("id"), entity: url.searchParams.get("entity") || undefined, limit: Number(url.searchParams.get("limit")) || 200 })),
);
route("GET", /^\/api\/graph\/lineage$/, async ({ app, url }) => {
  const target = url.searchParams.get("target");
  if (!target) return json(lineageGraph(app.store.read()));
  const lineage = lineageOf(app.store.read(), target);
  if (!lineage) throw notFound("리니지 대상");
  return json(lineage);
});

// Chat & settings
route("POST", /^\/api\/chat$/, async ({ app, request }) => {
  const body = await readJson(request);
  return json(await askWith(app, body.question, { history: Array.isArray(body.history) ? body.history : [] }));
});

route("PUT", /^\/api\/settings\/llm$/, async ({ app, request }) => {
  const body = await readJson(request);
  if (!PROVIDERS.includes(body.provider)) throw new Error("제공자는 none, anthropic, openai, ollama 중 하나입니다.");
  const llm = {
    provider: body.provider,
    model: typeof body.model === "string" ? body.model.trim().slice(0, 200) : "",
    baseUrl: typeof body.baseUrl === "string" ? body.baseUrl.trim().slice(0, 500) : "",
  };
  if (llm.baseUrl && !/^https?:\/\//.test(llm.baseUrl)) throw new Error("기본 주소는 http:// 또는 https://로 시작해야 합니다.");
  if (typeof body.apiKey === "string" && body.apiKey) {
    if (!["anthropic", "openai"].includes(body.provider)) throw new Error("API 키는 anthropic, openai 제공자에서만 저장합니다.");
    await app.secrets.update((s) => (s.llm[`${body.provider}ApiKey`] = body.apiKey.trim()));
  }
  await app.store.update((draft) => (draft.settings = { ...draft.settings, llm }));
  return json(llmSummary(app.store.read(), await app.secrets.read()));
});

export async function handleApi(request, app) {
  const url = new URL(request.url);
  if (["POST", "PUT", "DELETE", "PATCH"].includes(request.method)) {
    const origin = request.headers.get("origin");
    if (origin && origin !== url.origin) return json({ error: "다른 사이트에서 실행한 변경 요청은 허용하지 않습니다." }, 403);
  }
  for (const { method, pattern, handler } of routes) {
    if (method !== request.method) continue;
    const match = url.pathname.match(pattern);
    if (!match) continue;
    try {
      return await handler({ app, request, url, match });
    } catch (error) {
      const status = error.status ?? 400;
      if (status >= 500) console.error(error);
      return json({ error: error.name === "TimeoutError" ? "외부 응답 시간이 초과되었습니다." : error.message || "요청을 처리하지 못했습니다." }, status);
    }
  }
  return json({ error: "지원하지 않는 API 경로 또는 요청 방식입니다." }, 404);
}
