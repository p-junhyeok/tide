import { $, api, badge, button, dataTable, date, dialogHead, duration, emptyState, esc, fmt, icon, modal, navigate, pageHeading, refreshState, rerender, store, toast, triggerLabel } from "../lib.js";

const ACTIVE = new Set(["queued", "running"]);
const TYPE_LABEL = { source: "원천", model: "SQL 모델", graph: "지식 그래프" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tracking = new Set();

export const isActive = (run) => Boolean(run && ACTIVE.has(run.status));

// Most recent run per workflow: a live polled copy wins over the last /api/state snapshot.
export function latestRun(workflowId) {
  const live = store.ui.live?.[workflowId];
  const saved = store.state.runs.find((r) => r.workflowId === workflowId);
  if (live && (!saved || live.id === saved.id || live.startedAt >= saved.startedAt)) return live;
  return saved;
}

function upsertRun(run) {
  const runs = store.state.runs;
  const index = runs.findIndex((r) => r.id === run.id);
  if (index >= 0) runs[index] = run;
  else runs.unshift(run);
  store.ui.live = { ...store.ui.live, [run.workflowId]: run };
}

export async function startRun(workflowId) {
  const { runId } = await api(`/workflows/${encodeURIComponent(workflowId)}/run`, { method: "POST" });
  upsertRun({ id: runId, workflowId, workflowName: store.state.workflows.find((w) => w.id === workflowId)?.name, status: "queued", trigger: "manual", startedAt: new Date().toISOString(), nodes: [], summary: {} });
  rerender();
  trackRun(runId, { notify: true });
  return runId;
}

// Polls one run every second until it finishes, refreshing the canvas, run list and open run drawer.
export async function trackRun(runId, { notify = false } = {}) {
  if (tracking.has(runId)) return;
  tracking.add(runId);
  try {
    let run;
    for (let misses = 0; ; ) {
      try {
        run = await api(`/runs/${encodeURIComponent(runId)}`);
        misses = 0;
      } catch (error) {
        if (++misses > 5) throw error;
        await sleep(1500);
        continue;
      }
      upsertRun(run);
      if (["workflows", "runs", "schedules"].includes(store.ui.page)) rerender();
      if ($("#dialog").open && $("#dialog").dataset.runId === runId) showRun(runId, { keepScroll: true });
      if (!isActive(run)) break;
      await sleep(1000);
    }
    await refreshState();
    rerender();
    if ($("#dialog").open && $("#dialog").dataset.runId === runId) showRun(runId, { keepScroll: true });
    if (notify)
      toast(
        run.status === "succeeded" ? `'${run.workflowName}' 실행이 끝났습니다. 모든 작업이 성공했습니다.` : `'${run.workflowName}' 실행이 실패했습니다. 실패한 작업의 로그를 확인하세요.`,
        run.status !== "succeeded",
      );
  } catch (error) {
    if (notify) toast(`실행 상태를 확인하지 못했습니다: ${error.message}`, true);
  } finally {
    tracking.delete(runId);
  }
}

export function resumeTracking() {
  for (const run of store.state.runs) if (isActive(run)) trackRun(run.id);
}

export function runSummaryHtml(run) {
  const s = run.summary || {};
  const counts = run.nodes?.length
    ? `<span>${icon("check")} 성공 ${s.nodesSucceeded ?? run.nodes.filter((n) => n.status === "succeeded").length}</span><span>${icon("x")} 실패 ${s.nodesFailed ?? run.nodes.filter((n) => n.status === "failed").length}</span><span>${icon("chevron")} 건너뜀 ${s.nodesSkipped ?? run.nodes.filter((n) => n.status === "skipped").length}</span>${s.rowsLoaded != null ? `<span>${icon("database")} 원천 적재 ${fmt(s.rowsLoaded)}행</span>` : ""}`
    : "";
  return `<div class="run-summary">${badge(run.status)}<span>${triggerLabel(run.trigger)}</span><span>${date(run.startedAt)}</span><span>${isActive(run) ? "진행 중" : duration(run.durationMs)}</span>${counts}</div>`;
}

function testsHtml(tests) {
  if (!tests?.length) return "";
  return `<div class="test-list"><h4>데이터 테스트</h4><ul>${tests
    .map(
      (t) =>
        `<li class="${t.status === "passed" ? "ok" : "bad"}">${icon(t.status === "passed" ? "check" : "x")}<code>${esc(t.test)}</code><span>${t.status === "passed" ? "통과" : `실패 ${fmt(t.failures)}건`}</span>${
          t.examples?.length ? `<details><summary>실패 예시 ${t.examples.length}행 보기</summary>${dataTable(t.examples, null, { limit: 5, caption: `${t.test} 실패 예시` })}</details>` : ""
        }</li>`,
    )
    .join("")}</ul></div>`;
}

export function runNodesHtml(run, { compact = false } = {}) {
  if (run.error && !run.nodes?.length) return `<div class="callout error">${icon("alert")}<div><strong>실행을 시작하지 못했습니다</strong><p>${esc(run.error)}</p></div></div>`;
  if (!run.nodes?.length) return `<p class="muted">${isActive(run) ? "실행 대기열에 들어갔습니다. 앞선 실행이 끝나면 시작합니다." : "작업 기록이 없습니다."}</p>`;
  return `<ol class="run-nodes ${compact ? "compact" : ""}">${run.nodes
    .map((n) => {
      const open = !compact || n.status === "failed" || n.status === "running";
      return `<li class="run-node ${esc(n.status)}"><span class="run-marker" aria-hidden="true">${icon(n.status === "succeeded" ? "check" : n.status === "failed" ? "x" : n.status === "skipped" ? "chevron" : "clock")}</span><div class="run-node-body"><div class="run-node-head"><strong>${esc(n.label)}</strong><span class="type-chip ${n.type}">${TYPE_LABEL[n.type] || n.type}</span>${badge(n.status)}</div><div class="run-node-meta">${n.attempts > 1 ? `<span class="warn-text">${n.attempts}번째 시도</span>` : n.attempts ? "<span>1회 시도</span>" : ""}${n.status === "succeeded" || n.outputRows ? `<span>${n.type === "graph" ? `그래프 노드 ${fmt(n.outputRows)}개` : `${fmt(n.outputRows)}행`}</span>` : ""}${n.datasetId ? `<button type="button" class="link" data-action="ds-open" data-id="${esc(n.datasetId)}">${esc(n.datasetId)}</button>` : ""}${n.startedAt && n.finishedAt ? `<span>${duration(new Date(n.finishedAt) - new Date(n.startedAt))}</span>` : ""}</div>${n.error ? `<p class="run-error" role="note">${icon("alert")}${esc(n.error)}</p>` : ""}${testsHtml(n.tests)}${n.logs?.length ? `<details class="log-details" ${open ? "open" : ""}><summary>로그 ${n.logs.length}줄</summary><pre class="log-block">${esc(n.logs.join("\n"))}</pre></details>` : ""}</div></li>`;
    })
    .join("")}</ol>`;
}

export function showRun(id, { keepScroll = false } = {}) {
  const run = store.state.runs.find((r) => r.id === id);
  if (!run) return toast("실행 기록을 찾을 수 없습니다.", true);
  const d = $("#dialog");
  const scroll = d.scrollTop;
  modal(
    `${dialogHead("실행 상세", `${esc(run.workflowName)} · <span class="mono">${esc(run.id)}</span>`)}${runSummaryHtml(run)}${run.scheduledFor ? `<p class="muted">예약 기준 시각 ${date(run.scheduledFor)}</p>` : ""}${isActive(run) ? `<p class="live-note" role="status"><span class="pulse"></span>실행 중입니다. 1초마다 실제 상태를 가져옵니다.</p>` : ""}${run.error && !isActive(run) ? `<div class="callout error" role="alert">${icon("alert")}<p>${esc(run.error)}</p></div>` : ""}${runNodesHtml(run)}<div class="dialog-footer">${isActive(run) ? button("실행 취소", "run-cancel", { icon: "x", data: { id: run.id } }) : ""}${button("워크플로 열기", "run-open-workflow", { icon: "workflow", data: { id: run.workflowId } })}${button("다시 실행", "run-rerun", { primary: true, icon: "play", disabled: isActive(latestRun(run.workflowId)), data: { id: run.workflowId } })}</div>`,
    { drawer: true, wide: true, focus: !keepScroll },
  );
  d.dataset.runId = id;
  if (keepScroll) d.scrollTop = scroll;
}

const FILTERS = [
  ["all", "모든 상태"],
  ["active", "진행 중"],
  ["succeeded", "성공"],
  ["failed", "실패"],
];

function render() {
  const { state, ui } = store;
  const filter = ui.runFilter || "all";
  const runs = state.runs.filter((r) => filter === "all" || (filter === "active" ? isActive(r) : r.status === filter));
  const body = runs.length
    ? `<div class="table-scroll"><table class="list-table"><thead><tr><th scope="col">워크플로 / 실행</th><th scope="col">상태</th><th scope="col">시작</th><th scope="col">소요</th><th scope="col">작업</th><th scope="col"><span class="sr-only">상세</span></th></tr></thead><tbody>${runs
        .map((r) => {
          const ok = r.nodes?.filter((n) => n.status === "succeeded").length ?? 0;
          return `<tr><td><strong>${esc(r.workflowName)}</strong><small class="mono block">${esc(r.id)}</small></td><td>${badge(r.status)}<small class="block">${triggerLabel(r.trigger)}</small></td><td>${date(r.startedAt)}</td><td>${isActive(r) ? "진행 중" : duration(r.durationMs)}</td><td>${r.nodes?.length ? `${ok} / ${r.nodes.length} 성공` : r.error ? '<span class="error-text">시작 실패</span>' : "—"}</td><td>${button("상세", "run-detail", { class: "small", icon: "chevron", data: { id: r.id } })}</td></tr>`;
        })
        .join("")}</tbody></table></div>`
    : state.runs.length
      ? emptyState("조건에 맞는 실행이 없습니다", "필터를 바꿔 보세요.", "", "clock")
      : emptyState("아직 실행 기록이 없어요", "워크플로를 실행하면 작업별 로그, 재시도, 테스트 결과가 여기에 쌓입니다.", button("워크플로로 이동", "nav", { primary: true, icon: "workflow", data: { page: "workflows" } }), "clock");
  return `${pageHeading("OBSERVE", "실행 기록", "모든 실행의 작업별 상태, 로그, 재시도 횟수, 테스트 결과를 확인합니다.")}<section class="surface"><div class="section-toolbar"><h2>실행 <span class="count">${state.runs.length}</span></h2><label class="inline-field"><span>상태</span><select id="run-filter">${FILTERS.map(([k, l]) => `<option value="${k}" ${k === filter ? "selected" : ""}>${l}</option>`).join("")}</select></label></div>${body}</section>`;
}

export default {
  render,
  actions: {
    "run-detail": (el) => showRun(el.dataset.id),
    "run-cancel": async (el) => {
      el.disabled = true;
      try {
        await api(`/runs/${encodeURIComponent(el.dataset.id)}/cancel`, { method: "POST" });
        toast("실행을 취소하는 중입니다. 진행 중인 작업을 멈추고 나머지는 건너뜁니다.");
      } catch (error) {
        el.disabled = false;
        toast(error.message, true);
      }
    },
    "run-open-workflow": (el) => {
      store.ui.workflowId = el.dataset.id;
      $("#dialog").close();
      navigate("workflows");
    },
    "run-rerun": async (el) => {
      el.disabled = true;
      try {
        await startRun(el.dataset.id);
        const latest = latestRun(el.dataset.id);
        if (latest) showRun(latest.id);
      } catch (error) {
        el.disabled = false;
        toast(error.message, true);
      }
    },
  },
  change(e) {
    if (e.target.id !== "run-filter") return false;
    store.ui.runFilter = e.target.value;
    rerender();
    return true;
  },
};

