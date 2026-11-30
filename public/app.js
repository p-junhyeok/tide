import { $, closeDialog, codeKeydown, esc, icon, refreshState, setRenderer, store, toast } from "./lib.js";
import { handleDrawerEvent, handleDrop } from "./views/node-editor.js";
import { drafts } from "./views/wf-model.js";
import workflow from "./views/workflow.js";
import schedules from "./schedules.js";
import runs, { resumeTracking } from "./views/runs.js";
import datasets from "./views/datasets.js";
import graph from "./views/graph.js";
import sources from "./views/sources.js";
import ai from "./views/ai.js";

const PAGES = [
  ["workflows", "workflow", "워크플로", "워크플로", workflow],
  ["schedules", "calendar", "스케줄", "스케줄", schedules],
  ["runs", "history", "실행 기록", "실행", runs],
  ["datasets", "database", "데이터셋", "데이터", datasets],
  ["graph", "graph", "지식 그래프", "그래프", graph],
  ["sources", "plug", "원천 관리", "원천", sources],
  ["ai", "sparkle", "AI 스튜디오", "AI", ai],
];
const VIEWS = PAGES.map((p) => p[4]);
const TAB_KEYS = { datasets: "datasetsTab", graph: "graphTab", sources: "sourcesTab" };
const { ui } = store;
ui.page = pageFromHash();
ui.chat = [];
ui.live = {};

function pageFromHash() {
  const key = location.hash.slice(1);
  return PAGES.some((p) => p[0] === key) ? key : "workflows";
}

const actions = Object.assign(
  {
    "close-dialog": closeDialog,
    nav: (el) => (location.hash = el.dataset.page),
    tab: (el) => {
      ui[TAB_KEYS[el.dataset.tabset]] = el.dataset.tab;
      render();
      $(`[data-tabset="${el.dataset.tabset}"][data-tab="${el.dataset.tab}"]`)?.focus();
    },
  },
  ...VIEWS.map((v) => v.actions ?? {}),
);
const submits = Object.assign({}, ...VIEWS.map((v) => v.submit ?? {}));

function shell() {
  const caps = store.state.capabilities ?? {};
  $("#app").innerHTML = `<aside class="sidebar"><a class="brand" href="#workflows" aria-label="Tide 홈"><span class="brand-mark">${icon("wave")}</span><span class="brand-name">tide</span><span class="version">v${esc(caps.version ?? "")}</span></a><nav aria-label="주 메뉴"><ul>${PAGES.map(([key, ic, label, short]) => `<li><a class="nav-item" href="#${key}" data-nav="${key}">${icon(ic)}<span class="nav-label">${label}</span><span class="nav-short" aria-hidden="true">${short}</span></a></li>`).join("")}</ul></nav><div class="sidebar-foot"><p class="local-tag">${icon("shield")}<span>로컬 워크스페이스 · 127.0.0.1</span></p><a class="nav-item subtle" href="/api/export" download="tide-workspace.json">${icon("download")}<span class="nav-label">워크스페이스 내보내기</span></a><p class="foot-note">비밀 정보는 내보내기에 포함되지 않습니다.</p></div></aside><div class="main-shell"><header class="topbar"><p class="breadcrumbs"><span>Tide</span>${icon("chevron")}<strong id="crumb"></strong></p><div class="top-status" id="top-status"></div></header><main id="main" class="content" tabindex="-1"></main></div>`;
}

function topStatus() {
  const llm = store.state.capabilities?.llm;
  const active = store.state.runs.filter((r) => r.status === "running" || r.status === "queued").length;
  return `${active ? `<span class="status-pill live"><span class="pulse"></span>실행 중 ${active}</span>` : ""}${ui.offline ? `<span class="status-pill bad">${icon("alert")}서버 연결 끊김</span>` : ""}<span class="status-pill ${llm?.ready ? "ok" : ""}" title="AI 스튜디오 답변 모드">${icon(llm?.ready ? "sparkle" : "settings")}${llm?.ready ? `LLM: ${esc(llm.provider)}` : "규칙 모드"}</span><span class="status-pill ${store.state.capabilities?.python ? "ok" : ""}" title="Python 크롤러 실행 가능 여부">${icon("bug")}${store.state.capabilities?.python ? "Python 사용 가능" : "Python 없음"}</span>`;
}

function focusKey(el) {
  if (!el || el === document.body || !$("#main").contains(el)) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  if (el.dataset.action) return `[data-action="${CSS.escape(el.dataset.action)}"]${el.dataset.id ? `[data-id="${CSS.escape(el.dataset.id)}"]` : ""}${el.dataset.tab ? `[data-tab="${CSS.escape(el.dataset.tab)}"]` : ""}`;
  return null;
}

function render() {
  if (ui.dragging) return;
  const page = PAGES.find((p) => p[0] === ui.page) ?? PAGES[0];
  const key = focusKey(document.activeElement);
  const main = $("#main");
  try {
    main.innerHTML = page[4].render();
    page[4].mount?.();
  } catch (error) {
    console.error(error);
    main.innerHTML = `<div class="callout error">${icon("alert")}<div><strong>화면을 그리지 못했습니다</strong><p>${esc(error.message)}</p></div></div>`;
  }
  for (const a of document.querySelectorAll("[data-nav]")) {
    const on = a.dataset.nav === page[0];
    a.classList.toggle("active", on);
    if (on) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  }
  $("#crumb").textContent = page[2];
  $("#top-status").innerHTML = topStatus();
  document.title = `${page[2]} · Tide`;
  if (key) $(key)?.focus({ preventScroll: true });
}
setRenderer(render);

// ---------- event delegation ----------

document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-action]");
  if (!el || el.disabled) return;
  const handler = actions[el.dataset.action];
  if (!handler) return;
  try {
    await handler(el, e);
  } catch (error) {
    toast(error.message, true);
  }
});

document.addEventListener("submit", async (e) => {
  const form = e.target;
  const handler = submits[form.id];
  if (!handler) return;
  e.preventDefault();
  const submit = form.querySelector('[type="submit"]');
  if (submit) submit.disabled = true;
  try {
    await handler(form, Object.fromEntries(new FormData(form)));
  } catch (error) {
    toast(error.message, true);
  } finally {
    if (submit?.isConnected) submit.disabled = false;
  }
});

const delegate = (method) => async (e) => {
  if (handleDrawerEvent(e)) return;
  for (const v of VIEWS) {
    try {
      if (await v[method]?.(e)) return;
    } catch (error) {
      toast(error.message, true);
      return;
    }
  }
};
document.addEventListener("input", delegate("input"));
document.addEventListener("change", delegate("change"));

document.addEventListener("keydown", (e) => {
  codeKeydown(e, e.target.id === "k-code" ? 4 : 2);
  if (e.defaultPrevented) return;
  for (const v of VIEWS) if (v.keydown?.(e)) return;
});

for (const type of ["dragover", "dragleave", "drop"])
  document.addEventListener(type, (e) => {
    if (handleDrop(e)) return;
    sources.drop?.(e);
  });

const dialog = $("#dialog");
dialog.addEventListener("click", (e) => {
  if (e.target !== dialog) return;
  const r = dialog.getBoundingClientRect();
  if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
});
dialog.addEventListener("close", () => {
  dialog.dataset.runId = "";
  if (ui.nodeId) {
    const id = ui.nodeId;
    ui.nodeId = null;
    if (ui.page === "workflows") {
      render();
      document.querySelector(`[data-node="${CSS.escape(id)}"] .node-body`)?.focus();
    }
  }
});

window.addEventListener("hashchange", () => {
  ui.page = pageFromHash();
  ui.connectFrom = null;
  render();
  $("#main").focus({ preventScroll: true });
  window.scrollTo(0, 0);
});

window.addEventListener("beforeunload", (e) => {
  if (drafts.size) e.preventDefault();
});

async function sync() {
  try {
    await refreshState();
    resumeTracking();
  } catch {
    ui.offline = true;
  }
  render();
}

setInterval(() => {
  if (!ui.dragging && !dialog.open && ["workflows", "schedules", "runs"].includes(ui.page) && !document.hidden) sync();
}, 15000);

try {
  await refreshState();
  shell();
  render();
  resumeTracking();
} catch (error) {
  $("#app").innerHTML = `<div class="boot error-screen">${icon("alert")}<h1>워크스페이스에 연결할 수 없어요</h1><p>${esc(error.message)}</p><p>Tide 서버(또는 Docker 컨테이너)가 실행 중인지 확인하세요.</p><button type="button" class="btn primary" onclick="location.reload()">다시 연결</button></div>`;
}
