import { executeWorkflow, validateWorkflow, workspaceIndex } from "../core/workflow.mjs";

export class ConflictError extends Error {}

// Runs execute one at a time (DuckDB DDL on shared graph tables must not interleave),
// while the API keeps serving reads and edits. Progress is persisted after every node.
export function createRunner(app) {
  let chain = Promise.resolve();
  const active = new Map();
  const controllers = new Map();
  const started = new Set();

  async function context(state, workflowId, runId) {
    return {
      warehouse: app.warehouse,
      connections: state.connections,
      crawlers: state.crawlers,
      uploads: state.uploads,
      uploadsDir: app.uploadsDir,
      secrets: await app.secrets.read(),
      signal: controllers.get(runId)?.signal,
      retryDelayMs: app.retryDelayMs,
      ...workspaceIndex(state, workflowId),
    };
  }

  async function execute(workflowId, runId, metadata) {
    started.add(runId);
    const state = app.store.read();
    const workflow = state.workflows.find((item) => item.id === workflowId);
    const persistRun = (run) =>
      app.store.update((draft) => {
        const index = draft.runs.findIndex((item) => item.id === run.id);
        const value = { ...structuredClone(run), ...metadata };
        if (index >= 0) draft.runs[index] = value;
        else draft.runs.unshift(value);
      });
    // Progress events rewrite state.json; coalesce them to at most one write per 500ms (the UI polls at 1s).
    let lastWrite = 0;
    let pending = null;
    const writeRun = async (run) => {
      const snapshot = structuredClone(run);
      if (Date.now() - lastWrite >= 500) {
        lastWrite = Date.now();
        pending = null;
        return persistRun(snapshot);
      }
      if (!pending) {
        pending = snapshot;
        setTimeout(() => {
          if (pending) {
            const latest = pending;
            pending = null;
            lastWrite = Date.now();
            persistRun(latest).catch((error) => console.error("실행 진행 상황 저장 실패:", error.message));
          }
        }, 500).unref();
      } else pending = snapshot;
    };
    try {
      if (!workflow) throw new Error("실행할 워크플로를 찾을 수 없습니다.");
      // Cancelled while still queued: it was already marked cancelled; never show it as running.
      if (controllers.get(runId)?.signal.aborted) {
        const run = app.store.read().runs.find((item) => item.id === runId);
        return { run: { ...run, ...metadata }, datasets: [] };
      }
      const { run, datasets } = await executeWorkflow(workflow, await context(state, workflowId, runId), {
        runId,
        trigger: metadata.trigger,
        onProgress: writeRun,
      });
      pending = null;
      await app.store.update((draft) => {
        const index = draft.runs.findIndex((item) => item.id === run.id);
        draft.runs[index] = { ...run, ...metadata };
        const replaced = new Map(datasets.map((d) => [d.id, d]));
        draft.datasets = [...draft.datasets.filter((d) => !replaced.has(d.id)), ...datasets];
      });
      return { run: { ...run, ...metadata }, datasets };
    } catch (error) {
      const failed = {
        id: runId,
        workflowId,
        workflowName: workflow?.name ?? workflowId,
        status: "failed",
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 0,
        nodes: [],
        error: error.message,
        summary: {},
      };
      pending = null;
      await persistRun(failed);
      return { run: { ...failed, ...metadata }, datasets: [] };
    }
  }

  return {
    isActive: (workflowId) => active.has(workflowId),
    // Cooperative cancel: queued runs never start; running runs stop before the next node and kill crawlers.
    async cancel(runId) {
      const controller = controllers.get(runId);
      if (!controller) return false;
      controller.abort();
      // A run still waiting in the queue is shown as cancelled right away; execute() skips its nodes later.
      if (!started.has(runId))
        await app.store.update((draft) => {
          const run = draft.runs.find((item) => item.id === runId);
          if (run && run.status === "queued") Object.assign(run, { status: "cancelled", error: "사용자가 실행을 취소했습니다.", finishedAt: new Date().toISOString() });
        });
      return true;
    },
    busy: () => active.size > 0,
    // Resolves immediately with the queued run id; `done` settles when the run finished.
    async start(workflowId, metadata = { trigger: "manual" }) {
      const state = app.store.read();
      const workflow = state.workflows.find((item) => item.id === workflowId);
      if (!workflow) throw new Error("실행할 워크플로를 찾을 수 없습니다.");
      if (!workflow.nodes.length) throw new Error("실행할 작업이 없습니다. 원천 노드를 먼저 추가하세요.");
      validateWorkflow(workflow, workspaceIndex(state, workflowId));
      if (active.has(workflowId)) throw new ConflictError("이 워크플로는 이미 실행 중입니다. 끝난 뒤 다시 실행하세요.");
      const runId = `run-${crypto.randomUUID()}`;
      active.set(workflowId, runId);
      controllers.set(runId, new AbortController());
      await app.store.update((draft) => {
        draft.runs.unshift({
          id: runId,
          workflowId,
          workflowName: workflow.name,
          status: "queued",
          startedAt: new Date().toISOString(),
          finishedAt: null,
          durationMs: 0,
          nodes: [],
          summary: {},
          ...metadata,
        });
        draft.runs = draft.runs.slice(0, 1000);
      });
      const done = chain
        .then(() => execute(workflowId, runId, metadata))
        .finally(() => {
          active.delete(workflowId);
          controllers.delete(runId);
          started.delete(runId);
        });
      chain = done.catch(() => {});
      return { runId, done };
    },
    idle: () => chain,
  };
}
