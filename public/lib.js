const ICONS = {
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 11h18"/>',
  wave: '<path d="M3 9c3-5 6-5 9 0s6 5 9 0M3 16c3-5 6-5 9 0s6 5 9 0"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  workflow: '<rect x="3" y="3" width="6" height="6" rx="1.5"/><rect x="15" y="15" width="6" height="6" rx="1.5"/><path d="M6 9v9h9M9 6h9v9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 4 16 4 16 0V5M4 12c0 4 16 4 16 0"/>',
  plug: '<path d="M8 3v5m8-5v5M6 8h12v3a6 6 0 0 1-12 0V8Zm6 9v4"/>',
  sparkle: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5L12 3Z"/>',
  graph: '<circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="7" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.3 7 15.6 7M7.2 8.2l3.7 7.6M16.9 9.2 13.2 16"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  play: '<path d="m8 4 12 8-12 8V4Z"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  code: '<path d="m8 6-6 6 6 6m8-12 6 6-6 6"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10"/>',
  globe: '<circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/>',
  save: '<path d="M5 3h12l4 4v14H3V3h2Zm2 0v6h10V3M7 21v-8h10v8"/>',
  layout: '<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M9 3v18M9 12h12"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10v1"/>',
  alert: '<path d="M12 3 2 20h20L12 3Z"/><path d="M12 10v4m0 3v.5"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  upload: '<path d="M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5"/>',
  chat: '<path d="M21 11a9 9 0 0 1-9 9H4l-2 2V11a10 10 0 0 1 19 0Z"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  terminal: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m6 8 4 4-4 4m7 0h5"/>',
  trash: '<path d="M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16v4Z"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>',
  branch: '<circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="5" r="2.5"/><circle cx="19" cy="19" r="2.5"/><path d="M7.5 12h4l5-7m-5 7 5 7"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/>',
  file: '<path d="M6 3h8l5 5v13H6V3Z"/><path d="M14 3v5h5"/>',
  bug: '<rect x="7" y="7" width="10" height="13" rx="5"/><path d="M12 7V4M4 13h3m10 0h3M5 8l3 2m11-2-3 2M5 19l3-2m11 2-3-2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3m0 14v3M2 12h3m14 0h3M4.9 4.9 7 7m10 10 2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
};

export const icon = (name, cls = "") =>
  `<svg class="icon ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ICONS.grid}</svg>`;

export const $ = (q, root = document) => root.querySelector(q);
export const $$ = (q, root = document) => [...root.querySelectorAll(q)];

export const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const fmt = (n) => Number(n || 0).toLocaleString("ko-KR");

export const date = (v, empty = "기록 없음") =>
  v
    ? new Date(v).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : empty;

export const duration = (ms) => (ms == null ? "—" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);

export const bytes = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

// Shared mutable app state. Views read and mutate these objects, then call rerender().
export const store = {
  state: { workflows: [], runs: [], datasets: [], connections: [], schedules: [], uploads: [], crawlers: [], settings: {}, capabilities: {} },
  ui: {},
};

let renderer = () => {};
export const setRenderer = (fn) => (renderer = fn);
export const rerender = () => renderer();

export async function api(path, options = {}) {
  const init = { ...options };
  if (options.json !== undefined) {
    init.method ??= "POST";
    init.body = JSON.stringify(options.json);
    init.headers = { "Content-Type": "application/json", ...options.headers };
    delete init.json;
  }
  const res = await fetch(`/api${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || `요청을 처리하지 못했습니다. (HTTP ${res.status})`), { status: res.status });
  return body;
}

export async function refreshState() {
  store.state = await api("/state");
  store.ui.offline = false;
  store.ui.lastSyncedAt = new Date().toISOString();
}

let toastTimer;
// The toast is a manual popover so it shows above an open modal drawer; its text is cleared once hidden.
export function toast(message, error = false) {
  const el = $("#toast");
  clearTimeout(toastTimer);
  if (el.matches(":popover-open")) el.hidePopover();
  el.showPopover?.();
  el.innerHTML = `${icon(error ? "alert" : "check")}<span>${esc(message)}</span>`;
  el.className = error ? "visible error" : "visible";
  toastTimer = setTimeout(() => {
    el.className = "";
    toastTimer = setTimeout(() => {
      el.textContent = "";
      if (el.matches(":popover-open")) el.hidePopover();
    }, 250);
  }, error ? 7000 : 4500);
}

const GLOSSARY = [
  ["원천", "파일·API·DB·크롤러처럼 데이터를 가져오는 출발점"],
  ["적재", "가져온 데이터를 raw 테이블에 그대로 저장하는 일"],
  ["계층", "raw(원본) → staging(정제) → mart(분석·챗봇용 결과) 순서로 다듬는 단계"],
  ["SQL 모델", "SELECT 문 하나로 앞 단계 테이블을 정제·집계해 새 테이블을 만드는 작업"],
  ["테스트", "실행할 때마다 결과 테이블을 검사하는 규칙(빈 값, 중복, 최소 행 수 등)"],
  ["지식 그래프", "표의 행을 점(엔티티)과 선(관계)으로 바꿔 챗봇이 따라가며 근거를 찾게 한 것"],
  ["엔티티", "그래프의 점 하나하나가 되는 대상. 예: 상품, 고객"],
  ["관계", "엔티티끼리 잇는 선. 예: 고객 —주문함→ 상품"],
  ["리니지", "어떤 데이터가 어느 원천에서 어떤 단계를 거쳐 만들어졌는지 보여 주는 출처 경로"],
];

export function glossary(id) {
  return `<button type="button" class="glossary-btn" popovertarget="${id}" aria-label="용어 설명 열기">${icon("info")}<span>용어 설명</span></button><div popover id="${id}" class="glossary-pop" role="dialog" aria-label="용어 설명"><div class="glossary-head"><strong>용어 설명</strong><button type="button" class="icon-btn" popovertarget="${id}" popovertargetaction="hide" aria-label="용어 설명 닫기">${icon("x")}</button></div><dl>${GLOSSARY.map(([t, d]) => `<div><dt>${t}</dt><dd>${d}</dd></div>`).join("")}</dl></div>`;
}

const STATUS = {
  succeeded: ["성공", "check"],
  failed: ["실패", "x"],
  skipped: ["건너뜀", "chevron"],
  running: ["실행 중", "clock"],
  queued: ["대기 중", "clock"],
  cancelled: ["취소됨", "x"],
  pending: ["대기", "clock"],
  connected: ["연결 확인됨", "check"],
  configured: ["설정됨 · 미확인", "info"],
  passed: ["통과", "check"],
};
export function badge(status, label) {
  const [text, ic] = STATUS[status] || [status || "대기", "info"];
  return `<span class="badge ${esc(status)}">${icon(ic)}${esc(label ?? text)}</span>`;
}

export function button(text, action, opts = {}) {
  const attrs = Object.entries(opts.data || {})
    .map(([k, v]) => ` data-${k}="${esc(v)}"`)
    .join("");
  return `<button type="button" class="btn ${opts.primary ? "primary" : ""} ${opts.class || ""}" data-action="${action}"${attrs} ${opts.disabled ? "disabled" : ""} ${opts.label ? `aria-label="${esc(opts.label)}"` : ""}>${opts.icon ? icon(opts.icon) : ""}${text ? `<span>${text}</span>` : ""}</button>`;
}

export function pageHeading(eyebrow, title, description, actions = "") {
  return `<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1>${description ? `<p>${description}</p>` : ""}</div>${actions ? `<div class="heading-actions">${actions}</div>` : ""}</div>`;
}

export function emptyState(title, text, actions = "", ic = "workflow") {
  return `<div class="empty">${icon(ic)}<h3>${title}</h3><p>${text}</p>${actions ? `<div class="empty-actions">${actions}</div>` : ""}</div>`;
}

export function tabs(name, items, active) {
  return `<div class="tabs" role="tablist" aria-label="${esc(name)}">${items
    .map(
      ([key, label, ic]) =>
        `<button type="button" role="tab" class="tab ${key === active ? "active" : ""}" aria-selected="${key === active}" data-action="tab" data-tabset="${esc(name)}" data-tab="${esc(key)}">${ic ? icon(ic) : ""}${label}</button>`,
    )
    .join("")}</div>`;
}

const cellText = (v) => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
export function dataTable(rows, columns, { limit = 50, caption = "" } = {}) {
  if (!rows?.length) return '<div class="table-empty">표시할 행이 없습니다.</div>';
  const cols = columns?.length ? columns.map((c) => (typeof c === "string" ? c : c.name)) : Object.keys(rows[0]);
  return `<div class="table-scroll"><table class="data-table">${caption ? `<caption class="sr-only">${esc(caption)}</caption>` : ""}<thead><tr>${cols
    .map((c) => `<th scope="col">${esc(c)}</th>`)
    .join("")}</tr></thead><tbody>${rows
    .slice(0, limit)
    .map((row) => `<tr>${cols.map((c) => `<td>${row[c] == null ? '<span class="null">null</span>' : esc(cellText(row[c]))}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div>${rows.length > limit ? `<p class="table-footnote">${fmt(rows.length)}행 중 ${limit}행을 표시합니다.</p>` : ""}`;
}

export function dialogHead(title, sub = "") {
  return `<div class="dialog-head"><div><h2 id="dialog-title">${title}</h2>${sub ? `<p>${sub}</p>` : ""}</div><button type="button" class="icon-btn" data-action="close-dialog" aria-label="닫기">${icon("x")}</button></div>`;
}

export function modal(html, { drawer = false, wide = false, focus = true } = {}) {
  const d = $("#dialog");
  d.className = [drawer && "drawer", wide && "wide"].filter(Boolean).join(" ");
  d.setAttribute("aria-labelledby", "dialog-title");
  d.innerHTML = html;
  if (!d.open) d.showModal();
  if (focus) setTimeout(() => d.querySelector("[autofocus],input:not([type=hidden]),select,textarea,button:not(.icon-btn)")?.focus(), 0);
}
export const closeDialog = () => $("#dialog").open && $("#dialog").close();

// Asks a yes/no question inside the shared dialog; resolves true on confirm.
export function confirmDialog(title, text, confirmLabel = "확인", danger = true) {
  return new Promise((resolve) => {
    modal(
      `${dialogHead(title)}<p class="dialog-copy">${text}</p><div class="dialog-footer"><button type="button" class="btn" data-confirm="no">취소</button><button type="button" class="btn ${danger ? "danger-solid" : "primary"}" data-confirm="yes" autofocus>${confirmLabel}</button></div>`,
    );
    const d = $("#dialog");
    const done = (value) => {
      d.removeEventListener("click", onClick);
      d.removeEventListener("close", onClose);
      if (d.open) d.close();
      resolve(value);
    };
    const onClick = (e) => {
      const b = e.target.closest("[data-confirm]");
      if (b) done(b.dataset.confirm === "yes");
    };
    const onClose = () => done(false);
    d.addEventListener("click", onClick);
    d.addEventListener("close", onClose);
  });
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = Object.assign(document.createElement("textarea"), { value: text });
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
  }
  toast("클립보드에 복사했습니다.");
}

export function navigate(page, params) {
  if (params) Object.assign(store.ui, params);
  if (location.hash === `#${page}`) rerender();
  else location.hash = page;
}

export const triggerLabel = (t) => ({ scheduled: "예약 실행", "schedule-test": "스케줄 즉시 실행", manual: "수동 실행" })[t] || "수동 실행";

export const LAYERS = {
  origin: { label: "원천", color: "slate" },
  raw: { label: "RAW", color: "blue" },
  staging: { label: "STAGING", color: "amber" },
  mart: { label: "MART", color: "teal" },
  graph: { label: "GRAPH", color: "violet" },
};
export const layerTag = (layer) => `<span class="layer-tag ${LAYERS[layer]?.color || "slate"}">${esc(LAYERS[layer]?.label || layer)}</span>`;

// Tab inserts spaces in code editors; Shift+Tab still moves focus out, so there is no keyboard trap.
export function codeKeydown(e, spaces = 2) {
  const t = e.target;
  if (!t.matches?.("textarea.code") || e.key !== "Tab" || e.shiftKey) return;
  e.preventDefault();
  const { selectionStart: s, selectionEnd: end, value } = t;
  t.value = value.slice(0, s) + " ".repeat(spaces) + value.slice(end);
  t.selectionStart = t.selectionEnd = s + spaces;
  t.dispatchEvent(new Event("input", { bubbles: true }));
}

export function insertAtCursor(textarea, text) {
  const { selectionStart: s, selectionEnd: e, value } = textarea;
  textarea.value = value.slice(0, s) + text + value.slice(e);
  textarea.selectionStart = textarea.selectionEnd = s + text.length;
  textarea.focus();
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

export async function uploadFile(file) {
  const res = await fetch(`/api/uploads?name=${encodeURIComponent(file.name)}`, {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || "파일을 업로드하지 못했습니다.");
  await refreshState();
  return body;
}
