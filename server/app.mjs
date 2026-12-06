import { mkdir, mkdtemp, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { openWarehouse } from "../core/warehouse.mjs";
import { createInitialState, recoverInterruptedRuns, STATE_VERSION } from "../core/state.mjs";
import { computeNextRun, runDueSchedules } from "../core/scheduler.mjs";
import { createStore, createSecrets, readJsonFile } from "./store.mjs";
import { createRunner } from "./runner.mjs";
import { handleApi, askWith } from "./api.mjs";
import { trackCrawlerPids } from "../core/crawler.mjs";
import { handleMcpMessage, allowedMcpOrigin, MCP_VERSIONS } from "./mcp.mjs";

export const VERSION = "0.2.0";

function pythonAvailable() {
  const result = spawnSync(process.env.TIDE_PYTHON || "python3", ["--version"], { encoding: "utf8" });
  return result.status === 0 ? (result.stdout || result.stderr).trim() : null;
}

// dataDir null → fully in-memory workspace (tests).
export async function createApp({ dataDir = null, retryDelayMs, llmFetch, log = console } = {}) {
  let statePath = null;
  let state;
  if (dataDir) {
    await mkdir(path.join(dataDir, "uploads"), { recursive: true });
    statePath = path.join(dataDir, "state.json");
    state = await readJsonFile(statePath, null);
    if (state && state.version !== STATE_VERSION) {
      const backup = path.join(dataDir, `state.v${state.version ?? 1}-backup.json`);
      await rename(statePath, backup);
      log.warn(`이전 버전 작업 공간을 ${backup}에 보관하고 새 형식으로 시작합니다.`);
      state = null;
    }
  }
  state ??= createInitialState();
  if (dataDir) {
    const killed = await trackCrawlerPids(path.join(dataDir, "crawler-pids"));
    if (killed.length) log.warn(`이전 실행에서 남은 크롤러 프로세스 ${killed.length}개를 종료했습니다: ${killed.join(", ")}`);
  }
  recoverInterruptedRuns(state);
  for (const schedule of state.schedules)
    if (schedule.enabled && !schedule.nextRunAt) schedule.nextRunAt = computeNextRun(schedule);
  const app = {
    version: VERSION,
    dataDir,
    uploadsDir: dataDir ? path.join(dataDir, "uploads") : await mkdtemp(path.join(tmpdir(), "tide-uploads-")),
    store: createStore(state, statePath),
    secrets: createSecrets(dataDir ? path.join(dataDir, "secrets.json") : null),
    warehouse: await openWarehouse(dataDir ? path.join(dataDir, "warehouse.duckdb") : ":memory:"),
    python: pythonAvailable(),
    retryDelayMs,
    llmFetch,
  };
  await app.store.update(() => {});
  app.runner = createRunner(app);
  app.tick = (timestamp) =>
    runDueSchedules(app.store, async (workflowId, metadata) => (await app.runner.start(workflowId, metadata)).done, timestamp);
  app.mcp = (message) =>
    handleMcpMessage(message, {
      version: VERSION,
      toolContext: () => ({ warehouse: app.warehouse, getState: () => app.store.read() }),
      ask: (question) => askWith(app, question),
    });
  app.handle = async (request) => {
    const url = new URL(request.url);
    if (!allowedHost(request.headers.get("host") ?? url.host))
      return Response.json({ error: "허용되지 않은 Host입니다. 다른 이름으로 접속하려면 TIDE_ALLOWED_HOSTS에 추가하세요." }, { status: 421 });
    if (url.pathname === "/health") return Response.json({ status: "ok", version: VERSION });
    if (url.pathname === "/mcp") return handleMcpHttp(request, app);
    if (url.pathname.startsWith("/api/")) return handleApi(request, app);
    return null;
  };
  app.close = async () => {
    await app.runner.idle();
    app.warehouse.close();
  };
  return app;
}

// DNS-rebinding guard: a hostile page that rebinds its own domain to 127.0.0.1 is same-origin
// with itself, so Origin checks alone pass. Only local host names (plus an explicit allowlist) are served.
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]", "host.docker.internal"];
export function allowedHost(hostHeader) {
  if (!hostHeader) return true;
  const name = hostHeader.replace(/:\d+$/, "").toLowerCase();
  const extra = (process.env.TIDE_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return LOCAL_HOSTS.includes(name) || extra.includes(name);
}

async function handleMcpHttp(request, app) {
  if (!allowedMcpOrigin(request.headers.get("origin"), new URL(request.url).origin))
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32000, message: "Origin not allowed" } }, { status: 403 });
  if (request.method !== "POST") return new Response(null, { status: 405, headers: { Allow: "POST" } });
  const version = request.headers.get("mcp-protocol-version");
  if (version && !MCP_VERSIONS.includes(version))
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `Unsupported MCP-Protocol-Version: ${version}` } }, { status: 400 });
  if (!request.headers.get("content-type")?.includes("application/json"))
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Content-Type must be application/json" } }, { status: 415 });
  let message;
  try {
    message = await request.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, { status: 400 });
  }
  const response = await app.mcp(message);
  if (!response) return new Response(null, { status: 202 });
  return Response.json(response, { status: Array.isArray(message) ? 400 : 200 });
}
