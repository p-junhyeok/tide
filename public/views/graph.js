import { $, api, button, date, emptyState, esc, fmt, icon, navigate, pageHeading, rerender, store, tabs } from "../lib.js";
import { runSample } from "./workflow.js";

const PALETTE = ["c1", "c2", "c3", "c4", "c5", "c6"];
const colorCache = new Map();
const colorOf = (entity) => {
  if (!colorCache.has(entity)) colorCache.set(entity, PALETTE[colorCache.size % PALETTE.length]);
  return colorCache.get(entity);
};

const g = { version: null, stats: null, results: null, entity: null, lineage: null, lineageKey: null, error: null };
const graphVersion = () => store.state.datasets.find((d) => d.id === "graph.nodes")?.updatedAt ?? "none";

async function load(fn) {
  try {
    await fn();
    g.error = null;
  } catch (error) {
    g.error = error.message;
  }
  if (store.ui.page === "graph") rerender();
}

function ensureLoaded() {
  const version = graphVersion();
  if (g.version !== version) {
    g.version = version;
    g.stats = null;
    g.entity = null;
    g.results = null;
    g.lineageKey = null;
    load(async () => {
      g.stats = await api("/graph/stats");
      if (!g.results && g.stats.entities[0]) await listEntities(g.stats.entities[0].entity, false, { filter: false });
    });
  }
  const wanted = store.ui.entityId;
  if (wanted && g.entityRequested !== `${version}|${wanted}`) {
    g.entityRequested = `${version}|${wanted}`;
    g.entityError = null;
    api(`/graph/entities/${encodeURIComponent(wanted)}`)
      .then((entity) => (g.entity = entity))
      .catch((error) => (g.entityError = error.message))
      .finally(() => store.ui.page === "graph" && rerender());
  }
  const key = `${store.ui.lineageTarget ?? ""}|${store.state.datasets.map((d) => d.updatedAt).join()}`;
  if ((store.ui.graphTab ?? "knowledge") === "lineage" && g.lineageKey !== key) {
    g.lineageKey = key;
    g.lineage = null;
    load(async () => {
      g.lineage = await api(`/graph/lineage${store.ui.lineageTarget ? `?target=${encodeURIComponent(store.ui.lineageTarget)}` : ""}`);
    });
  }
}

async function listEntities(entity, render = true, { filter = true } = {}) {
  if (filter) store.ui.graphFilter = entity;
  store.ui.graphQuery = "";
  const result = await api(`/graph/subgraph?entity=${encodeURIComponent(entity)}&limit=100`);
  // subgraph?entity= also returns neighbours of other types; keep only the requested type.
  g.results = { label: `${entity} 전체`, items: result.nodes.filter((n) => n.entity === entity) };
  if (render) rerender();
}

// ---------- knowledge ----------

function statsBlock() {
  const s = g.stats;
  const labelOf = (entity) => s.entities.find((e) => e.entity === entity)?.label || entity;
  return `<div class="graph-stats"><div class="stat-group"><h3>엔티티 <span class="count">${fmt(s.nodeCount)}</span></h3><div class="stat-chips">${s.entities
    .map((e) => `<button type="button" class="stat-chip ${colorOf(e.entity)} ${store.ui.graphFilter === e.entity ? "active" : ""}" data-action="gr-filter" data-entity="${esc(e.entity)}" aria-pressed="${store.ui.graphFilter === e.entity}"><span class="dot"></span><strong>${esc(e.label || e.entity)}</strong><span class="mono">${esc(e.entity)}</span><b>${fmt(e.count)}</b></button>`)
    .join("")}</div></div><div class="stat-group"><h3>관계 <span class="count">${fmt(s.edgeCount)}</span></h3><ul class="relation-stats">${s.relations
    .map((r) => `<li><span>${esc(labelOf(r.from_entity))}</span>${icon("arrow")}<span>${esc(labelOf(r.to_entity))}</span><span class="rel-label">${esc(r.label || r.type)}${r.label && r.label !== r.type ? ` <span class="mono hint">${esc(r.type)}</span>` : ""}</span><b>${fmt(r.count)}</b></li>`)
    .join("")}</ul></div></div>`;
}

function resultsBlock() {
  const r = g.results;
  return `<div class="graph-results"><form id="graph-search" class="search-row" role="search"><label class="search-field">${icon("search")}<span class="sr-only">엔티티 검색어</span><input name="q" type="search" placeholder="예: 키보드, 김민수" value="${esc(store.ui.graphQuery ?? "")}" autocomplete="off"></label><label class="sr-only" for="graph-entity-filter">엔티티 종류</label><select id="graph-entity-filter" name="entity"><option value="">모든 종류</option>${g.stats.entities.map((e) => `<option value="${esc(e.entity)}" ${store.ui.graphFilter === e.entity ? "selected" : ""}>${esc(e.label || e.entity)}</option>`).join("")}</select><button class="btn primary" type="submit">${icon("search")}<span>찾기</span></button></form>${
    r
      ? `<p class="hint" role="status">${esc(r.label)} · ${fmt(r.items.length)}개${r.items.length >= 100 ? " (최대 100개 표시)" : ""}</p>${
          r.items.length
            ? `<ul class="entity-list">${r.items.map((n) => `<li><button type="button" class="entity-item ${n.id === store.ui.entityId ? "active" : ""}" data-action="gr-entity" data-id="${esc(n.id)}"><span class="dot ${colorOf(n.entity)}"></span><span><strong>${esc(n.title)}</strong><small>${esc(n.entity_label || n.entity)} · <span class="mono">${esc(n.key)}</span></small></span>${icon("chevron")}</button></li>`).join("")}</ul>`
            : '<p class="empty-inline">찾은 엔티티가 없습니다. 다른 단어로 찾거나 종류를 바꿔 보세요.</p>'
        }`
      : '<p class="hint">검색하거나 위의 엔티티 종류를 누르세요.</p>'
  }</div>`;
}

function radial(entity) {
  const neighbors = entity.neighbors.slice(0, 60);
  const W = 640;
  const H = 400;
  const cx = W / 2;
  const cy = H / 2;
  const inner = neighbors.length > 24 ? 24 : neighbors.length;
  const points = neighbors.map((n, i) => {
    const ring = i < inner ? 0 : 1;
    const count = ring ? neighbors.length - inner : inner;
    const index = ring ? i - inner : i;
    const angle = (index / Math.max(count, 1)) * Math.PI * 2 - Math.PI / 2 + (ring ? Math.PI / count : 0);
    const radius = ring ? 185 : 130;
    return { n, x: cx + Math.cos(angle) * radius * 1.35, y: cy + Math.sin(angle) * radius * 0.82 };
  });
  const pct = (v, total) => `${((v / total) * 100).toFixed(2)}%`;
  return `<div class="radial" role="group" aria-label="${esc(entity.title)}과 이웃 ${neighbors.length}개"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${points.map((p) => `<line x1="${cx}" y1="${cy}" x2="${p.x}" y2="${p.y}" class="${p.n.direction}"/>`).join("")}</svg><span class="radial-node center ${colorOf(entity.entity)}" style="left:50%;top:50%">${esc(entity.title)}</span>${points
    .map((p) => `<button type="button" class="radial-node ${colorOf(p.n.entity)}" style="left:${pct(p.x, W)};top:${pct(p.y, H)}" data-action="gr-entity" data-id="${esc(p.n.id)}" title="${esc(`${p.n.direction === "out" ? "→" : "←"} ${p.n.label || p.n.type}: ${p.n.title}`)}">${esc(p.n.title)}</button>`)
    .join("")}</div>${entity.neighbors.length > 60 ? `<p class="hint">이웃 ${fmt(entity.neighbors.length)}개 중 60개만 그림에 표시합니다. 전체 목록은 아래에 있습니다.</p>` : ""}`;
}

function entityBlock() {
  if (!store.ui.entityId) return `<div class="entity-placeholder">${icon("graph")}<p>엔티티를 고르면 속성, 이웃, 출처가 여기에 나타납니다.</p></div>`;
  const e = g.entity;
  if (g.entityError) return `<div class="callout error">${icon("alert")}<div><strong>엔티티를 불러오지 못했습니다</strong><p>${esc(g.entityError)} 그래프가 다시 만들어졌다면 검색으로 다시 찾아 주세요.</p></div></div>`;
  if (!e || e.id !== store.ui.entityId) return '<p class="live-note"><span class="pulse"></span>엔티티를 불러오는 중…</p>';
  const groups = new Map();
  for (const n of e.neighbors) {
    const key = `${n.direction}|${n.type}`;
    if (!groups.has(key)) groups.set(key, { ...n, items: [] });
    groups.get(key).items.push(n);
  }
  const props = Object.entries(e.properties ?? {});
  return `<article class="entity-detail" aria-labelledby="entity-title"><header><span class="type-pill ${colorOf(e.entity)}">${esc(e.entity_label || e.entity)} · <span class="mono">${esc(e.entity)}</span></span><h2 id="entity-title" tabindex="-1">${esc(e.title)}</h2><p class="mono hint">${esc(e.id)}</p></header>${e.neighbors.length ? radial(e) : ""}<div class="entity-columns"><section><h3>속성</h3>${props.length ? `<dl class="props"><div><dt>key</dt><dd class="mono">${esc(e.key)}</dd></div>${props.map(([k, v]) => `<div><dt class="mono">${esc(k)}</dt><dd>${esc(typeof v === "number" ? fmt(v) : typeof v === "object" ? JSON.stringify(v) : v)}</dd></div>`).join("")}</dl>` : '<p class="hint">속성이 없습니다.</p>'}</section><section><h3>이웃 <span class="count">${fmt(e.neighbors.length)}</span></h3>${
    groups.size
      ? [...groups.values()]
          .map((grp) => `<div class="neighbor-group"><h4>${grp.direction === "out" ? icon("arrow") : `<span class="flip">${icon("arrow")}</span>`} <span>${esc(grp.label || grp.type)}${grp.direction === "out" ? "" : " (받음)"}</span>${grp.label && grp.label !== grp.type ? ` <span class="mono hint">${esc(grp.type)}</span>` : ""}</h4><div class="chips">${grp.items.map((n) => `<button type="button" class="chip" data-action="gr-entity" data-id="${esc(n.id)}"><span class="dot ${colorOf(n.entity)}"></span>${esc(n.title)}</button>`).join("")}</div></div>`)
          .join("")
      : '<p class="hint">연결된 이웃이 없습니다.</p>'
  }${e.truncated ? '<p class="hint">이웃이 많아 일부만 표시했습니다.</p>' : ""}</section></div><section class="provenance"><h3>${icon("branch")} 출처</h3><dl class="facts"><div><dt>원본 테이블</dt><dd><button type="button" class="link mono" data-action="ds-open" data-id="${esc(e.source_table)}">${esc(e.source_table)}</button></dd></div><div><dt>만든 실행</dt><dd>${e.run_id ? `<button type="button" class="link mono" data-action="run-detail" data-id="${esc(e.run_id)}">${esc(e.run_id.slice(0, 12))}…</button>` : "—"}</dd></div><div><dt>갱신</dt><dd class="mono">${esc(e.updated_at ? String(e.updated_at).slice(0, 16) : "—")}</dd></div></dl>${button(`${esc(e.entity_label || e.entity)} 리니지 보기`, "gr-lineage-of", { icon: "branch", class: "small", data: { target: e.entity } })}</section></article>`;
}

function knowledgeTab() {
  if (g.error && !g.stats) return `<div class="callout error">${icon("alert")}<div><p>${esc(g.error)}</p></div></div>`;
  if (!g.stats) return '<p class="live-note"><span class="pulse"></span>그래프 통계를 불러오는 중…</p>';
  if (!g.stats.nodeCount)
    return emptyState("지식 그래프가 아직 없습니다", "지식 그래프 작업이 있는 워크플로를 실행하면 엔티티와 관계가 여기에 나타납니다. 커머스 샘플로 바로 만들어 볼 수 있습니다.", button("샘플 실행", "gr-run-sample", { primary: true, icon: "play" }), "graph");
  return `${statsBlock()}<div class="graph-split">${resultsBlock()}<div class="surface entity-panel">${entityBlock()}</div></div>`;
}

// ---------- lineage ----------

const COLUMNS = [
  ["origin", "원천"],
  ["raw", "raw"],
  ["staging", "staging"],
  ["mart", "mart"],
  ["graph", "지식 그래프"],
];

function lineageDiagram(data) {
  const BOX_W = 180;
  const BOX_H = 46;
  const GAP_X = 52;
  const GAP_Y = 16;
  const columnOf = (n) => (n.kind === "origin" ? 0 : n.layer === "graph" || n.kind === "entity" || n.kind === "relation" ? 4 : Math.max(0, COLUMNS.findIndex(([k]) => k === n.layer)));
  // graph.nodes / graph.edges tables carry no lineage edges; entities and relations represent them.
  const nodesShown = data.nodes.filter((n) => !(n.kind === "dataset" && n.layer === "graph"));
  const cols = COLUMNS.map(() => []);
  for (const n of nodesShown) cols[columnOf(n)].push(n);
  // Order each column by the average row of its parents (barycenter) to cut edge crossings.
  const row = new Map();
  cols.forEach((c, ci) => {
    const parentRow = (n) => {
      const rows = data.edges.filter((e) => e.target === n.id && row.has(e.source)).map((e) => row.get(e.source));
      return rows.length ? rows.reduce((a, b) => a + b, 0) / rows.length : Infinity;
    };
    c.sort((a, b) => (ci ? parentRow(a) - parentRow(b) : 0) || a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label));
    c.forEach((n, i) => row.set(n.id, i));
  });
  const used = cols.map((c, i) => (c.length ? i : -1)).filter((i) => i >= 0);
  const pos = new Map();
  used.forEach((ci, x) => cols[ci].forEach((n, y) => pos.set(n.id, { x: 20 + x * (BOX_W + GAP_X), y: 44 + y * (BOX_H + GAP_Y) })));
  const width = 40 + used.length * (BOX_W + GAP_X) - GAP_X;
  const height = 64 + Math.max(...cols.map((c) => c.length)) * (BOX_H + GAP_Y);
  const target = data.target;
  const edges = data.edges
    .filter((e) => pos.has(e.source) && pos.has(e.target))
    .map((e) => {
      const a = pos.get(e.source);
      const b = pos.get(e.target);
      const x1 = a.x + BOX_W;
      const y1 = a.y + BOX_H / 2;
      const x2 = b.x;
      const y2 = b.y + BOX_H / 2;
      const dx = Math.max(40, (x2 - x1) / 2);
      return `<path d="M${x1} ${y1} C${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}" class="lin-edge ${e.type}"/>`;
    })
    .join("");
  const headers = used.map((ci, x) => `<span class="lin-col" style="left:${20 + x * (BOX_W + GAP_X)}px;width:${BOX_W}px">${COLUMNS[ci][1]}</span>`).join("");
  const nodes = nodesShown
    .map((n) => {
      const p = pos.get(n.id);
      const cls = `lin-node ${n.kind} ${n.layer} ${n.missing ? "missing" : ""} ${n.id === target ? "target" : ""}`;
      const sub = n.kind === "dataset" ? (n.missing ? "아직 없음" : `${fmt(n.rowCount)}행 · ${date(n.updatedAt)}`) : n.kind === "entity" ? "엔티티" : n.kind === "relation" ? "관계" : "원천";
      const inner = `<strong>${esc(n.label)}</strong><small>${esc(sub)}</small>`;
      const style = `left:${p.x}px;top:${p.y}px;width:${BOX_W}px;height:${BOX_H}px" title="${esc(n.label)}`;
      if (n.kind === "dataset" && !n.missing) return `<button type="button" class="${cls}" style="${style}" data-action="ds-open" data-id="${esc(n.id)}" aria-label="${esc(n.label)} 데이터셋 열기">${inner}</button>`;
      if (n.kind === "entity") return `<button type="button" class="${cls}" style="${style}" data-action="gr-filter" data-entity="${esc(n.id.replace(/^entity:/, ""))}" aria-label="${esc(n.label)} 엔티티 보기">${inner}</button>`;
      return `<div class="${cls}" style="${style}">${inner}</div>`;
    })
    .join("");
  return `<div class="lineage-scroll" tabindex="0" aria-label="리니지 그래프. 화면보다 넓으면 줄여서 보여 주고, 더 작은 화면에서는 가로로 스크롤할 수 있습니다"><div class="lineage-sizer"><div class="lineage-canvas" style="width:${width}px;height:${height}px" data-w="${width}" data-h="${height}">${headers}<svg width="${width}" height="${height}" aria-hidden="true">${edges}</svg>${nodes}</div></div></div>`;
}

function lineageTab() {
  const { state, ui } = store;
  const entities = g.stats?.entities ?? [];
  const options = [["", "전체 리니지"], ...entities.map((e) => [e.entity, `엔티티 · ${e.entity} (${e.label})`]), ...state.datasets.filter((d) => d.layer !== "graph").map((d) => [d.id, `데이터셋 · ${d.id}`])];
  const data = g.lineage;
  const body = g.error && !data
    ? `<div class="callout error">${icon("alert")}<div><p>${esc(g.error)}</p></div></div>`
    : !data
      ? '<p class="live-note"><span class="pulse"></span>리니지를 계산하는 중…</p>'
      : !data.nodes.length
        ? emptyState("리니지가 아직 없습니다", "워크플로를 실행하면 원천 → raw → staging → mart → 엔티티 흐름이 실행 기록에서 계산됩니다.", button("샘플 실행", "gr-run-sample", { primary: true, icon: "play" }), "branch")
        : `${data.summary ? `<div class="lineage-summary"><h3>${icon("branch")} 출처 경로</h3>${(data.paths?.length ? data.paths.map((p) => p.join(" → ")) : data.summary.split("\n")).map((line) => `<p class="mono">${esc(line)}</p>`).join("")}</div>` : ""}${lineageDiagram(data)}<div class="legend"><span><i class="lg origin"></i>원천</span><span><i class="lg raw"></i>raw</span><span><i class="lg staging"></i>staging</span><span><i class="lg mart"></i>mart</span><span><i class="lg entity"></i>엔티티·관계</span><span><i class="lg missing"></i>아직 실행되지 않음</span></div>`;
  return `<section class="surface"><div class="section-toolbar"><div><h2>리니지 그래프</h2><p>실행 기록과 확정된 그래프 설정으로 계산한 실제 생성 관계입니다. 추측하지 않습니다.</p></div><label class="inline-field"><span>대상</span><select id="lineage-target">${options.map(([v, l]) => `<option value="${esc(v)}" ${v === (ui.lineageTarget ?? "") ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label></div>${body}</section>`;
}

// Scales the lineage canvas down to the container width (not below 60% so labels stay readable; narrower screens scroll).
function fitLineage() {
  const scroll = $(".lineage-scroll");
  const canvas = $(".lineage-canvas");
  if (!scroll || !canvas) return;
  const w = Number(canvas.dataset.w);
  const h = Number(canvas.dataset.h);
  const scale = Math.max(0.6, Math.min(1, (scroll.clientWidth - 2) / w));
  canvas.style.transform = scale < 1 ? `scale(${scale})` : "";
  Object.assign(canvas.parentElement.style, { width: `${Math.ceil(w * scale)}px`, height: `${Math.ceil(h * scale)}px` });
}
window.addEventListener("resize", () => store.ui.page === "graph" && fitLineage());

function render() {
  ensureLoaded();
  const tab = store.ui.graphTab ?? "knowledge";
  return `${pageHeading("KNOWLEDGE", "지식 그래프", "엔티티(값)와 리니지(출처)를 같은 그래프에서 탐색합니다. 챗봇은 이 그래프를 근거로 답합니다.")}${tabs("graph", [["knowledge", "지식 그래프", "graph"], ["lineage", "리니지", "branch"]], tab)}<div role="tabpanel">${tab === "lineage" ? lineageTab() : knowledgeTab()}</div>`;
}

export default {
  render,
  mount() {
    fitLineage();
    const title = $("#entity-title");
    if (store.ui.focusEntity && title) {
      store.ui.focusEntity = false;
      // After app render restores focus to the clicked button, move it to the detail heading.
      queueMicrotask(() => {
        $(".entity-panel")?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        $("#entity-title")?.focus({ preventScroll: true });
      });
    }
  },
  actions: {
    "gr-filter": async (el) => {
      store.ui.graphTab = "knowledge";
      navigate("graph");
      await load(() => listEntities(el.dataset.entity, false));
    },
    "gr-entity": (el) => {
      store.ui.entityId = el.dataset.id;
      store.ui.graphTab = "knowledge";
      store.ui.focusEntity = true;
      navigate("graph");
    },
    "gr-lineage-of": (el) => navigate("graph", { graphTab: "lineage", lineageTarget: el.dataset.target }),
    "gr-run-sample": async (el) => {
      el.disabled = true;
      await runSample();
    },
  },
  submit: {
    "graph-search": async (form, values) => {
      const q = values.q.trim();
      store.ui.graphQuery = q;
      store.ui.graphFilter = values.entity || null;
      if (!q && values.entity) return load(() => listEntities(values.entity, false));
      if (!q) {
        g.results = null;
        return rerender();
      }
      await load(async () => {
        const items = await api(`/graph/search?q=${encodeURIComponent(q)}${values.entity ? `&entity=${encodeURIComponent(values.entity)}` : ""}&limit=50`);
        g.results = { label: `'${q}' 검색 결과${values.entity ? ` (종류: ${values.entity})` : ""}`, items };
      });
    },
  },
  change(e) {
    if (e.target.id === "lineage-target") {
      store.ui.lineageTarget = e.target.value || null;
      rerender();
      return true;
    }
    return false;
  },
};

