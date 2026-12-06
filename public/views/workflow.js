import { $, api, button, closeDialog, confirmDialog, dialogHead, esc, fmt, glossary, icon, modal, navigate, refreshState, rerender, store, toast } from "../lib.js";
import { renderScheduleForm } from "../schedules.js";
import { TYPES, SOURCE_KINDS, openNode, refreshDrawer, actions as editorActions } from "./node-editor.js";
import { isActive, latestRun, runNodesHtml, runSummaryHtml, startRun } from "./runs.js";
import { CONFLICT_HINT, current, drafts, editable, isDirty, nodeById, outputOf, saved, takenNames, topoLayers, uniqueName } from "./wf-model.js";

const NODE_W = 236;
const NODE_H = 120;
const STATUS_TEXT = { succeeded: "성공", failed: "실패", skipped: "건너뜀", running: "실행 중", pending: "대기", queued: "대기" };

function nodeDetail(n) {
  if (n.type === "source") return `${SOURCE_KINDS[n.config.kind]?.label ?? n.config.kind} → <span class="mono">raw.${esc(n.config.table)}</span>`;
  if (n.type === "model") return `<span class="mono">${esc(outputOf(n))}</span>${n.config.tests?.length ? ` · 테스트 ${n.config.tests.length}` : ""}`;
  return `엔티티 ${n.config.entities?.length ?? 0} · 관계 ${n.config.relations?.length ?? 0}`;
}

function renderNode(n, run) {
  const t = TYPES[n.type];
  const r = run?.nodes?.find((x) => x.nodeId === n.id);
  const status = r?.status;
  const connecting = store.ui.connectFrom;
  const statusLine = r
    ? `<span class="node-state ${status}">${status === "running" ? '<span class="pulse"></span>' : icon(status === "succeeded" ? "check" : status === "failed" ? "x" : "clock")}${STATUS_TEXT[status] ?? status}${r.attempts > 1 ? ` · ${r.attempts}번째 시도` : ""}</span><span>${status === "succeeded" ? (n.type === "graph" ? `${fmt(r.outputRows)} 노드` : `${fmt(r.outputRows)}행`) : ""}</span>`
    : `<span class="node-state idle">${run && isActive(run) ? "대기" : "실행 기록 없음"}</span>`;
  return `<div class="flow-node ${t.color} ${status || ""} ${store.ui.selectedId === n.id ? "selected" : ""} ${connecting === n.id ? "connect-source" : ""}" style="left:${n.x}px;top:${n.y}px" data-node="${esc(n.id)}"><button type="button" class="node-body" data-action="wf-node" data-id="${esc(n.id)}" aria-label="${esc(n.label)} · ${t.name}${r ? ` · ${STATUS_TEXT[status] ?? status}` : ""}${connecting && connecting !== n.id ? " · 여기로 연결" : " · 설정 열기"}"><span class="node-top"><span class="node-icon">${icon(t.icon)}</span><span class="node-type">${t.name}</span></span><strong class="node-label">${esc(n.label)}</strong><span class="node-detail">${nodeDetail(n)}</span><span class="node-footer">${statusLine}</span></button>${n.type !== "graph" ? `<button type="button" class="port out" data-action="wf-port" data-id="${esc(n.id)}" aria-label="${esc(n.label)}에서 연결 시작" title="연결 시작">${icon("plus")}</button>` : ""}${n.type !== "source" ? '<span class="port in" aria-hidden="true"></span>' : ""}</div>`;
}

function edgePath(a, b) {
  const x1 = a.x + NODE_W;
  const y1 = a.y + NODE_H / 2;
  const x2 = b.x;
  const y2 = b.y + NODE_H / 2;
  const dx = Math.max(60, Math.abs(x2 - x1) / 2);
  return { d: `M${x1} ${y1} C${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`, mx: (x1 + x2) / 2, my: (y1 + y2) / 2 };
}

function renderEdges(wf, run) {
  const statusOf = (id) => run?.nodes?.find((n) => n.nodeId === id)?.status;
  const parts = wf.edges.map((e) => {
    const a = nodeById(e.source, wf);
    const b = nodeById(e.target, wf);
    if (!a || !b) return null;
    const p = edgePath(a, b);
    const flowing = statusOf(e.source) === "succeeded" && statusOf(e.target) === "running";
    return { e, a, b, p, cls: `${statusOf(e.source) === "succeeded" ? "done" : ""} ${flowing ? "flowing" : ""}` };
  }).filter(Boolean);
  const svg = `<svg class="edges" aria-hidden="true"><defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="8" refY="5" orient="auto"><path d="M1,1 L8,5 L1,9" fill="none" stroke="currentColor" stroke-width="1.5"/></marker></defs>${parts.map(({ p, cls }) => `<path d="${p.d}" class="edge ${cls}" marker-end="url(#arrow)"/>`).join("")}</svg>`;
  const buttons = parts.map(({ e, a, b, p }) => `<button type="button" class="edge-delete" style="left:${p.mx}px;top:${p.my}px" data-action="wf-remove-edge" data-source="${esc(e.source)}" data-target="${esc(e.target)}" aria-label="${esc(a.label)}에서 ${esc(b.label)}로 가는 연결 삭제" title="연결 삭제">${icon("x")}</button>`).join("");
  return svg + buttons;
}

function quickstart() {
  const { state, ui } = store;
  if (state.runs.length && !ui.quickstart) return "";
  const succeeded = state.runs.some((r) => r.status === "succeeded");
  const hasGraph = state.datasets.some((d) => d.id === "graph.nodes" && d.rowCount);
  const sample = state.workflows.find((w) => w.id === "wf-commerce");
  const running = sample && isActive(latestRun(sample.id));
  const step = (n, done, title, text, action) => `<li class="${done ? "done" : ""}"><span class="step-no">${done ? icon("check") : n}</span><div><strong>${title}</strong><p>${text}</p>${action}</div></li>`;
  return `<section class="quickstart" aria-labelledby="qs-title"><div class="qs-head"><div><div class="eyebrow">처음이라면</div><h2 id="qs-title">10분 안에 데이터에서 답까지</h2><p>내장 커머스 샘플이 실제로 적재·정제·그래프화됩니다. 가짜 결과는 없습니다.</p></div>${ui.quickstart ? `<button type="button" class="icon-btn" data-action="wf-qs-close" aria-label="시작 가이드 닫기">${icon("x")}</button>` : ""}</div><ol class="qs-steps">${step(
    1,
    succeeded,
    "샘플 실행",
    "상품·고객·주문 원천 → SQL 모델 → 지식 그래프",
    button(running ? "실행 중…" : sample ? "샘플 실행" : "샘플 워크플로 만들고 실행", "wf-qs-run", { primary: !succeeded, icon: "play", class: "small", disabled: running }),
  )}${step(2, false, "지식 그래프 보기", "상품·카테고리·고객이 어떻게 이어졌는지 확인", button("지식 그래프 열기", "nav", { icon: "graph", class: "small", disabled: !hasGraph, data: { page: "graph" } }))}${step(3, false, "AI에게 질문", "\"평균 가격은 얼마야?\"처럼 묻고 근거와 함께 답 받기", button("AI 스튜디오 열기", "nav", { icon: "sparkle", class: "small", disabled: !succeeded, data: { page: "ai" } }))}</ol></section>`;
}

function runPanel(wf, run) {
  if (!run) return "";
  return `<section class="surface run-panel" aria-labelledby="run-panel-title" aria-live="polite"><div class="section-toolbar"><div><h2 id="run-panel-title">${isActive(run) ? '<span class="pulse"></span>실행 진행 상황' : "최근 실행 결과"}</h2>${runSummaryHtml(run)}</div><div class="row-actions">${isActive(run) ? button("실행 취소", "run-cancel", { icon: "x", class: "small", data: { id: run.id } }) : ""}${button("전체 로그", "run-detail", { icon: "terminal", class: "small", data: { id: run.id } })}</div></div>${runNodesHtml(run, { compact: true })}</section>`;
}

function render() {
  const { state, ui } = store;
  if (!state.workflows.some((w) => w.id === ui.workflowId)) ui.workflowId = state.workflows[0]?.id;
  const wf = current();
  if (!wf)
    return `${quickstart()}<div class="empty">${icon("workflow")}<h3>워크플로가 없습니다</h3><p>빈 워크플로를 만들거나 커머스 샘플로 시작하세요.</p><div class="empty-actions">${button("새 워크플로", "wf-new", { primary: true, icon: "plus" })}</div></div>`;
  const run = latestRun(wf.id);
  const running = isActive(run);
  const dirty = isDirty();
  const schedules = state.schedules.filter((s) => s.workflowId === wf.id);
  const hasGraph = wf.nodes.some((n) => n.type === "graph");
  const width = Math.max(960, ...wf.nodes.map((n) => n.x + NODE_W + 80));
  const height = Math.max(480, ...wf.nodes.map((n) => n.y + NODE_H + 60));
  const zoom = ui.zoom ?? 1;
  return `${quickstart()}<section class="wf-header" aria-label="워크플로 정보"><div class="wf-title"><span class="wf-tile">${icon("workflow")}</span><div class="wf-name"><label for="workflow-select" class="sr-only">워크플로 선택</label><div class="select-wrap"><select id="workflow-select">${state.workflows.map((w) => `<option value="${esc(w.id)}" ${w.id === wf.id ? "selected" : ""}>${esc((drafts.get(w.id) ?? w).name)}${isDirty(w.id) ? " (저장 전)" : ""}</option>`).join("")}</select></div><button type="button" class="icon-btn" data-action="wf-info" aria-label="이름과 설명 편집" title="이름과 설명 편집">${icon("edit")}</button>${glossary("glossary-wf")}<span class="save-state ${dirty ? "dirty" : ""}" role="status">${dirty ? `${icon("info")}저장 전 변경 있음` : `${icon("check")}저장됨`}</span></div><p class="wf-desc">${esc(wf.description || "설명이 없습니다.")}</p></div><div class="wf-actions">${button("", "wf-new", { icon: "plus", class: "ghost", label: "새 워크플로" })}${button("", "wf-delete", { icon: "trash", class: "ghost", label: "워크플로 삭제" })}${button(schedules.length ? `스케줄 ${schedules.length}개` : "스케줄 설정", "wf-schedule", { icon: "calendar" })}${button(ui.saving ? "저장 중…" : "저장", "wf-save", { icon: "save", disabled: !dirty || ui.saving })}${button(running ? "실행 중…" : dirty ? "저장 후 실행" : "실행", "wf-run", { primary: true, icon: "play", disabled: running || ui.saving || !wf.nodes.length })}</div>${ui.saveError?.id === wf.id ? `<div class="callout error save-error" role="alert">${icon("alert")}<div><strong>저장하지 못했습니다</strong><p>${esc(ui.saveError.message)}</p>${/다른 워크플로|사용 중/.test(ui.saveError.message) && !ui.saveError.message.includes("함께 삭제") ? `<p class="hint">${esc(CONFLICT_HINT)}</p>` : ""}</div><button type="button" class="icon-btn" data-action="wf-dismiss-error" aria-label="오류 닫기">${icon("x")}</button></div>` : ""}</section>
<section class="editor" aria-label="워크플로 편집기"><aside class="palette" aria-label="작업 추가"><h2>작업 추가</h2>${Object.entries(TYPES)
    .map(([type, t]) => {
      const disabled = type === "graph" && hasGraph;
      return `<button type="button" class="palette-item ${t.color}" data-action="wf-add-node" data-type="${type}" ${disabled ? "disabled" : ""}><span class="node-icon">${icon(t.icon)}</span><span><strong>${t.name}</strong><small>${disabled ? "워크플로당 하나만 둘 수 있습니다" : t.hint}</small></span>${icon("plus")}</button>`;
    })
    .join("")}<p class="palette-note">${icon("info")}노드 오른쪽의 <b>+</b>를 누른 뒤 다음 작업을 누르면 연결됩니다.</p></aside><div class="canvas-wrap"><div class="canvas-toolbar"><span class="canvas-label">${fmt(wf.nodes.length)}개 작업 · ${fmt(wf.edges.length)}개 연결</span><div class="row-actions">${button("자동 정렬", "wf-layout", { icon: "layout", class: "small", disabled: !wf.nodes.length })}<span class="zoom"><button type="button" class="icon-btn" data-action="wf-zoom" data-step="-0.1" aria-label="축소">−</button><span aria-live="polite">${Math.round(zoom * 100)}%</span><button type="button" class="icon-btn" data-action="wf-zoom" data-step="0.1" aria-label="확대">+</button></span></div></div>${ui.connectFrom ? `<div class="connect-banner" role="status">${icon("link")}<span><b>${esc(nodeById(ui.connectFrom, wf)?.label)}</b> 다음에 실행할 작업을 누르세요.</span><button type="button" class="btn small" data-action="wf-connect-cancel">취소 (Esc)</button></div>` : ""}<div class="canvas-scroll" id="canvas-scroll">${
    wf.nodes.length
      ? `<div class="graph-canvas ${ui.connectFrom ? "connecting" : ""}" style="width:${width}px;height:${height}px;transform:scale(${zoom})">${renderEdges(wf, run)}${wf.nodes.map((n) => renderNode(n, run)).join("")}</div>`
      : `<div class="canvas-empty">${icon("workflow")}<h3>빈 워크플로입니다</h3><p>왼쪽에서 <b>원천</b>을 추가해 데이터를 가져오고, <b>SQL 모델</b>로 다듬고, <b>지식 그래프</b>로 챗봇이 읽게 만드세요.</p>${button("원천 추가", "wf-add-node", { primary: true, icon: "plus", data: { type: "source" } })}</div>`
  }</div><p class="canvas-hint">${icon("info")}작업을 눌러 설정을 열고, 끌어서 옮길 수 있습니다. 키보드로는 Tab으로 작업을 고르고 Enter로 엽니다.</p></div></section>${runPanel(wf, run)}`;
}

// ---------- drag ----------

function mount() {
  const canvas = $(".graph-canvas");
  if (!canvas) return;
  const scroller = $("#canvas-scroll");
  if (store.ui.canvasScroll) [scroller.scrollLeft, scroller.scrollTop] = store.ui.canvasScroll;
  scroller.addEventListener("scroll", () => (store.ui.canvasScroll = [scroller.scrollLeft, scroller.scrollTop]), { passive: true });
  canvas.addEventListener("click", (e) => {
    if (e.target !== canvas || !store.ui.selectedId) return;
    store.ui.selectedId = null;
    rerender();
  });
  canvas.addEventListener("pointerdown", (e) => {
    const body = e.target.closest(".node-body");
    if (!body || e.button !== 0 || store.ui.connectFrom) return;
    const el = body.parentElement;
    const id = el.dataset.node;
    const start = { x: e.clientX, y: e.clientY };
    const origin = { ...(nodeById(id) ?? {}) };
    const zoom = store.ui.zoom ?? 1;
    let moved = false;
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) < 6) return;
      if (!moved) {
        moved = true;
        store.ui.dragging = true;
        body.setPointerCapture(e.pointerId);
      }
      const node = nodeById(id, editable());
      node.x = Math.round(Math.max(16, origin.x + (ev.clientX - start.x) / zoom));
      node.y = Math.round(Math.max(16, origin.y + (ev.clientY - start.y) / zoom));
      el.style.left = `${node.x}px`;
      el.style.top = `${node.y}px`;
      const wf = current();
      const svg = canvas.querySelector(".edges");
      const paths = svg.querySelectorAll("path.edge");
      const buttons = canvas.querySelectorAll(".edge-delete");
      wf.edges.forEach((edge, i) => {
        const a = nodeById(edge.source, wf);
        const b = nodeById(edge.target, wf);
        if (!a || !b || !paths[i]) return;
        const p = edgePath(a, b);
        paths[i].setAttribute("d", p.d);
        Object.assign(buttons[i].style, { left: `${p.mx}px`, top: `${p.my}px` });
      });
    };
    const up = () => {
      body.removeEventListener("pointermove", move);
      body.removeEventListener("pointerup", up);
      body.removeEventListener("pointercancel", up);
      if (moved) {
        // Swallow only the click that ends this drag; if the browser never fires it, the next real click still works.
        store.ui.suppressClick = true;
        setTimeout(() => (store.ui.suppressClick = false), 0);
        store.ui.dragging = false;
        rerender();
      }
    };
    body.addEventListener("pointermove", move);
    body.addEventListener("pointerup", up);
    body.addEventListener("pointercancel", up);
  });
}

// ---------- persistence ----------

async function save() {
  const { ui } = store;
  const wf = current();
  ui.saving = true;
  ui.saveError = null;
  rerender();
  try {
    await api(`/workflows/${encodeURIComponent(wf.id)}`, { method: "PUT", json: { name: wf.name, description: wf.description ?? "", nodes: wf.nodes, edges: wf.edges } });
    drafts.delete(wf.id);
    await refreshState();
    toast("워크플로를 저장했습니다.");
    return true;
  } catch (error) {
    ui.saveError = { id: wf.id, message: error.message };
    return false;
  } finally {
    ui.saving = false;
    rerender();
  }
}

async function run() {
  const wf = current();
  if (isDirty() && !(await save())) return;
  try {
    await startRun(wf.id);
  } catch (error) {
    toast(error.message, true);
    rerender();
  }
}

const overlaps = (wf, x, y) => wf.nodes.some((n) => Math.abs(n.x - x) < NODE_W + 24 && Math.abs(n.y - y) < NODE_H + 24);

// Right of the selected node if any, otherwise the first free slot inside the visible part of the canvas.
function nextPosition(wf, type, anchor) {
  const step = NODE_H + 40;
  if (anchor) {
    const x = anchor.x + NODE_W + 80;
    let y = anchor.y;
    while (overlaps(wf, x, y)) y += step;
    return { x, y };
  }
  const scroller = $("#canvas-scroll");
  const zoom = store.ui.zoom ?? 1;
  const left = (scroller?.scrollLeft ?? 0) / zoom;
  const top = (scroller?.scrollTop ?? 0) / zoom;
  const width = Math.max(NODE_W + 80, (scroller?.clientWidth ?? 960) / zoom);
  const height = Math.max(NODE_H + 80, (scroller?.clientHeight ?? 480) / zoom);
  const columns = Math.max(1, Math.floor((width - 40) / (NODE_W + 80)));
  const preferred = Math.min(columns - 1, { source: 0, model: 1, graph: 2 }[type]);
  const order = [preferred, ...Array.from({ length: columns }, (_, i) => i).filter((i) => i !== preferred)];
  for (const col of order) {
    const x = Math.round(left + 40 + col * (NODE_W + 80));
    for (let y = Math.round(top + 40); y + NODE_H <= top + height; y += step) if (!overlaps(wf, x, y)) return { x, y };
  }
  const x = Math.round(left + 40 + preferred * (NODE_W + 80));
  let y = Math.round(top + 40);
  while (overlaps(wf, x, y)) y += step;
  return { x, y };
}

function autoLayout() {
  const wf = editable();
  const depth = topoLayers(wf);
  const rows = new Map();
  for (const n of [...wf.nodes].sort((a, b) => a.y - b.y)) {
    const d = depth.get(n.id) ?? 0;
    const row = rows.get(d) ?? 0;
    n.x = 40 + d * (NODE_W + 80);
    n.y = 40 + row * (NODE_H + 48);
    rows.set(d, row + 1);
  }
  rerender();
}

function workflowForm() {
  const hasSample = store.state.workflows.some((w) => w.id === "wf-commerce");
  modal(
    `${dialogHead("새 워크플로", "빈 캔버스에서 시작하거나, 커머스 샘플로 전체 흐름을 바로 확인하세요.")}<form id="wf-create-form"><fieldset class="kind-grid two"><legend class="sr-only">시작 방법</legend><label class="kind-card active"><input type="radio" name="template" value="" checked><span class="kind-icon">${icon("plus")}</span><strong>빈 워크플로</strong><small>원천부터 직접 추가합니다</small></label><label class="kind-card ${hasSample ? "disabled" : ""}"><input type="radio" name="template" value="commerce" ${hasSample ? "disabled" : ""}><span class="kind-icon">${icon("sparkle")}</span><strong>커머스 샘플</strong><small>${hasSample ? "이미 워크스페이스에 있습니다" : "원천 3 · 모델 4 · 지식 그래프"}</small></label></fieldset><div class="field" id="wf-name-field"><label for="wf-name">워크플로 이름</label><input id="wf-name" name="name" maxlength="120" placeholder="예: 경쟁사 가격 모니터링" required></div><div class="dialog-footer"><button type="button" class="btn" data-action="close-dialog">취소</button><button class="btn primary" type="submit">${icon("plus")}<span>만들기</span></button></div></form>`,
  );
}

export async function runSample() {
  let sample = store.state.workflows.find((w) => w.id === "wf-commerce");
  if (!sample) {
    sample = await api("/workflows", { json: { template: "commerce" } });
    await refreshState();
  }
  store.ui.workflowId = sample.id;
  store.ui.quickstart = true;
  navigate("workflows");
  await startRun(sample.id);
}

export default {
  render,
  mount,
  actions: {
    ...editorActions,
    "wf-node": (el) => {
      if (store.ui.suppressClick) return (store.ui.suppressClick = false);
      const id = el.dataset.id;
      const from = store.ui.connectFrom;
      if (from) {
        store.ui.connectFrom = null;
        if (from === id) return rerender();
        const wf = current();
        const target = nodeById(id, wf);
        if (target.type === "source") {
          rerender();
          return toast("원천 작업 앞에는 다른 작업을 연결할 수 없습니다.", true);
        }
        if (wf.edges.some((e) => e.source === from && e.target === id)) {
          rerender();
          return toast("이미 연결되어 있습니다.", true);
        }
        editable().edges.push({ source: from, target: id });
        rerender();
        $(`[data-node="${CSS.escape(id)}"] .node-body`)?.focus();
        return toast(`'${nodeById(from).label}' → '${target.label}' 연결을 추가했습니다.`);
      }
      store.ui.preview = null;
      store.ui.suggest = null;
      openNode(id);
      rerender();
    },
    "wf-port": (el) => {
      store.ui.connectFrom = store.ui.connectFrom === el.dataset.id ? null : el.dataset.id;
      rerender();
      $(".flow-node:not(.connect-source) .node-body")?.focus();
    },
    "wf-connect-cancel": () => {
      store.ui.connectFrom = null;
      rerender();
    },
    "wf-remove-edge": (el) => {
      const wf = editable();
      wf.edges = wf.edges.filter((e) => !(e.source === el.dataset.source && e.target === el.dataset.target));
      rerender();
      refreshDrawer();
    },
    "wf-remove-node": async (el) => {
      const id = el.dataset.id;
      const node = nodeById(id);
      if (!(await confirmDialog("작업 삭제", `'${esc(node.label)}' 작업과 연결선을 캔버스에서 지웁니다. 이미 만들어진 테이블은 지우지 않습니다. 저장해야 반영됩니다.`, "삭제"))) return openNode(id);
      const wf = editable();
      wf.nodes = wf.nodes.filter((n) => n.id !== id);
      wf.edges = wf.edges.filter((e) => e.source !== id && e.target !== id);
      store.ui.nodeId = null;
      if (store.ui.selectedId === id) store.ui.selectedId = null;
      rerender();
    },
    "wf-add-node": async (el) => {
      const type = el.dataset.type;
      const template = await api(`/node-template/${type}`);
      const wf = editable();
      const taken = takenNames();
      const count = wf.nodes.filter((n) => n.type === type).length;
      if (type === "source") template.config.table = uniqueName("new_source", taken.tables);
      if (type === "model") {
        template.config.name = uniqueName("new_model", taken.models);
        const lastSource = [...wf.nodes].reverse().find((n) => n.type === "source");
        template.config.sql = lastSource ? `select *\nfrom {{ source('${lastSource.config.table}') }}` : "select 1 as id";
      }
      if (count) template.label = `${template.label} ${count + 1}`;
      const anchor = nodeById(store.ui.selectedId, wf);
      Object.assign(template, nextPosition(wf, type, anchor));
      wf.nodes.push(template);
      const linked = anchor && anchor.type !== "graph" && type !== "source";
      if (linked) wf.edges.push({ source: anchor.id, target: template.id });
      store.ui.connectFrom = null;
      store.ui.preview = null;
      store.ui.suggest = null;
      rerender();
      $(`[data-node="${CSS.escape(template.id)}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
      openNode(template.id);
      if (linked) toast(`'${anchor.label}' 다음에 연결했습니다.`);
    },
    "wf-layout": autoLayout,
    "wf-zoom": (el) => {
      store.ui.zoom = Math.min(1.4, Math.max(0.5, Math.round(((store.ui.zoom ?? 1) + Number(el.dataset.step)) * 10) / 10));
      rerender();
    },
    "wf-save": save,
    "wf-run": run,
    "ne-save-run": async () => {
      closeDialog();
      await run();
    },
    "wf-dismiss-error": () => {
      store.ui.saveError = null;
      rerender();
    },
    "wf-new": workflowForm,
    "wf-info": () => {
      const wf = current();
      modal(
        `${dialogHead("워크플로 정보")}<form id="wf-info-form"><div class="field"><label for="wf-info-name">이름</label><input id="wf-info-name" name="name" value="${esc(wf.name)}" maxlength="120" required></div><div class="field"><label for="wf-info-desc">설명 <span class="optional">선택</span></label><textarea id="wf-info-desc" name="description" rows="3" maxlength="500">${esc(wf.description ?? "")}</textarea></div><p class="hint">저장 버튼을 눌러야 서버에 반영됩니다.</p><div class="dialog-footer"><button type="button" class="btn" data-action="close-dialog">취소</button><button class="btn primary" type="submit">적용</button></div></form>`,
      );
    },
    "wf-delete": async () => {
      const wf = saved();
      if (!(await confirmDialog("워크플로 삭제", `'${esc(wf.name)}'를 삭제합니다. 실행 기록은 남습니다. 이 워크플로를 쓰는 스케줄이 있으면 먼저 지워야 합니다.<label class="check-row"><input type="checkbox" id="wf-delete-data"> 이 워크플로가 만든 테이블과 지식 그래프 데이터도 함께 삭제 (되돌릴 수 없음)</label>`, "삭제"))) return;
      const dropData = Boolean(document.querySelector("#wf-delete-data")?.checked);
      try {
        await api(`/workflows/${encodeURIComponent(wf.id)}${dropData ? "?dropData=true" : ""}`, { method: "DELETE" });
        drafts.delete(wf.id);
        await refreshState();
        store.ui.workflowId = store.state.workflows[0]?.id;
        rerender();
        toast(dropData ? "워크플로와 데이터를 삭제했습니다." : "워크플로를 삭제했습니다. 데이터셋은 그대로 남아 있습니다.");
      } catch (error) {
        toast(error.message, true);
      }
    },
    "wf-schedule": () => {
      const list = store.state.schedules.filter((s) => s.workflowId === store.ui.workflowId);
      if (list.length > 1) return navigate("schedules", { scheduleWorkflow: store.ui.workflowId });
      store.ui.scheduleId = list[0]?.id ?? null;
      modal(renderScheduleForm(list[0]));
    },
    "wf-qs-run": async (el) => {
      el.disabled = true;
      try {
        await runSample();
      } catch (error) {
        toast(error.message, true);
        el.disabled = false;
      }
    },
    "wf-qs-close": () => {
      store.ui.quickstart = false;
      rerender();
    },
  },
  submit: {
    "node-form": () => {
      closeDialog();
    },
    "wf-create-form": async (form, values) => {
      const created = await api("/workflows", { json: values.template === "commerce" ? { template: "commerce" } : { name: values.name } });
      await refreshState();
      store.ui.workflowId = created.id;
      closeDialog();
      navigate("workflows");
      toast(values.template === "commerce" ? "커머스 샘플을 만들었습니다. 실행해 보세요." : "빈 워크플로를 만들었습니다. 원천부터 추가하세요.");
    },
    "wf-info-form": (form, values) => {
      const wf = editable();
      wf.name = values.name.trim();
      wf.description = values.description.trim();
      closeDialog();
      rerender();
    },
  },
  change(e) {
    if (e.target.id === "workflow-select") {
      store.ui.workflowId = e.target.value;
      store.ui.connectFrom = null;
      store.ui.selectedId = null;
      store.ui.canvasScroll = null;
      rerender();
      return true;
    }
    if (e.target.name === "template" && e.target.closest("#wf-create-form")) {
      const form = e.target.form;
      form.querySelectorAll(".kind-card").forEach((card) => card.classList.toggle("active", card.querySelector("input").checked));
      const sample = e.target.value === "commerce";
      $("#wf-name-field").hidden = sample;
      $("#wf-name").required = !sample;
      return true;
    }
    return false;
  },
  keydown(e) {
    if (e.key === "Escape" && store.ui.connectFrom && !$("#dialog").open) {
      store.ui.connectFrom = null;
      rerender();
      return true;
    }
    return false;
  },
};

