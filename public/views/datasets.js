import { $, $$, api, button, dataTable, date, emptyState, esc, fmt, icon, layerTag, navigate, pageHeading, rerender, store, tabs } from "../lib.js";
import { runSample } from "./workflow.js";

const ORDER = ["raw", "staging", "mart", "graph"];
const LAYER_TEXT = {
  raw: "원천에서 가져온 그대로의 데이터",
  staging: "형식을 정리한 중간 결과",
  mart: "분석과 챗봇이 쓰는 최종 결과",
  graph: "지식 그래프의 노드와 관계",
};

const preview = new Map();

// Cached per dataset version so a new run shows fresh rows.
const previewKey = (d) => `${d.id}@${d.updatedAt}`;
async function loadPreview(d) {
  const key = previewKey(d);
  preview.set(key, { loading: true });
  try {
    preview.set(key, { result: await api(`/datasets/${encodeURIComponent(d.id)}/preview?limit=50`) });
  } catch (error) {
    preview.set(key, { error: error.message });
  }
  if (store.ui.page === "datasets" && store.ui.datasetId === d.id) rerender();
}

function catalog() {
  const { state, ui } = store;
  const groups = ORDER.map((layer) => [layer, state.datasets.filter((d) => d.layer === layer).sort((a, b) => a.id.localeCompare(b.id))]).filter(([, list]) => list.length);
  return `<nav class="catalog" aria-label="데이터셋 목록"><label class="search-field">${icon("search")}<span class="sr-only">데이터셋 검색</span><input id="dataset-search" type="search" placeholder="이름으로 찾기" value="${esc(ui.datasetSearch ?? "")}" autocomplete="off"></label>${groups
    .map(
      ([layer, list]) =>
        `<div class="catalog-group"><h3>${layerTag(layer)}<small>${LAYER_TEXT[layer]}</small></h3><ul>${list
          .map(
            (d) =>
              `<li data-search="${esc(d.id.toLowerCase())}"><button type="button" class="catalog-item ${d.id === ui.datasetId ? "active" : ""}" data-action="ds-open" data-id="${esc(d.id)}" ${d.id === ui.datasetId ? 'aria-current="true"' : ""}><span class="mono">${esc(d.id.split(".")[1])}</span><small>${fmt(d.rowCount)}행 · ${d.columns.length}열</small></button></li>`,
          )
          .join("")}</ul></div>`,
    )
    .join("")}</nav>`;
}

function testsList(tests) {
  if (!tests?.length) return '<p class="hint">정의된 테스트가 없습니다.</p>';
  return `<ul class="test-list compact">${tests.map((t) => `<li class="${t.status === "passed" ? "ok" : "bad"}">${icon(t.status === "passed" ? "check" : "x")}<code>${esc(t.test)}</code><span>${t.status === "passed" ? "통과" : `실패 ${fmt(t.failures)}건`}</span></li>`).join("")}</ul>`;
}

function detail(d) {
  const { state } = store;
  const p = preview.get(previewKey(d));
  if (!p) loadPreview(d);
  const downstream = state.datasets.filter((x) => x.upstream?.includes(d.id));
  const wf = state.workflows.find((w) => w.id === d.workflowId);
  const link = (id) => (state.datasets.some((x) => x.id === id) ? `<button type="button" class="chip mono" data-action="ds-open" data-id="${esc(id)}">${esc(id)}</button>` : `<span class="chip mono muted">${esc(id)}</span>`);
  const columns = d.columns.filter((c) => !c.name.startsWith("_tide_"));
  const meta = d.columns.length - columns.length;
  return `<article class="surface ds-detail" aria-labelledby="ds-title"><header class="ds-head"><div>${layerTag(d.layer)}<h2 id="ds-title" class="mono">${esc(d.id)}</h2>${d.description ? `<p>${esc(d.description)}</p>` : ""}</div><div class="row-actions"><a class="btn" href="/api/datasets/${encodeURIComponent(d.id)}/csv" download="${esc(d.id)}.csv">${icon("download")}<span>CSV 다운로드</span></a>${button("리니지 보기", "ds-lineage", { icon: "branch", primary: true, data: { id: d.id } })}</div></header>
  <dl class="facts"><div><dt>행 수</dt><dd>${fmt(d.rowCount)}</dd></div><div><dt>형태</dt><dd>${d.kind === "view" ? "뷰" : "테이블"}</dd></div><div><dt>갱신</dt><dd>${date(d.updatedAt)}</dd></div><div><dt>만든 실행</dt><dd>${d.runId ? `<button type="button" class="link mono" data-action="run-detail" data-id="${esc(d.runId)}">${esc(d.runId.slice(0, 12))}…</button>` : "—"}</dd></div><div><dt>워크플로</dt><dd>${wf ? `<button type="button" class="link" data-action="run-open-workflow" data-id="${esc(wf.id)}">${esc(wf.name)}</button>` : esc(d.workflowId ?? "—")}</dd></div></dl>
  <div class="ds-flow"><div><h3>어디서 왔나</h3><div class="chips">${d.origin ? `<span class="chip">${icon("globe")}${esc(d.origin.label)}</span>` : ""}${d.upstream?.length ? d.upstream.map(link).join("") : d.origin ? "" : '<span class="hint">상위 데이터 없음</span>'}</div></div><span class="flow-arrow" aria-hidden="true">${icon("arrow")}</span><div><h3>어디로 가나</h3><div class="chips">${downstream.length ? downstream.map((x) => link(x.id)).join("") : '<span class="hint">이 데이터를 쓰는 하위 데이터셋이 없습니다</span>'}</div></div></div>
  ${d.tests ? `<section><h3>데이터 테스트 (최근 실행)</h3>${testsList(d.tests)}</section>` : ""}
  <section><h3>컬럼 <span class="count">${columns.length}</span>${meta ? `<small class="hint"> · Tide 메타 컬럼 ${meta}개 제외</small>` : ""}</h3><div class="table-scroll"><table class="list-table"><thead><tr><th scope="col">이름</th><th scope="col">타입</th><th scope="col">설명</th><th scope="col">동의어 (챗봇용)</th></tr></thead><tbody>${columns
    .map((c) => `<tr><td class="mono">${esc(c.name)}</td><td class="mono muted">${esc(c.type)}</td><td>${esc(c.description ?? "")}</td><td>${c.synonyms?.length ? `<div class="chips">${c.synonyms.map((s) => `<span class="chip small">${esc(s)}</span>`).join("")}</div>` : ""}</td></tr>`)
    .join("")}</tbody></table></div>${d.layer !== "raw" && d.layer !== "graph" && !columns.some((c) => c.description) ? '<p class="hint">컬럼 설명과 동의어는 워크플로의 SQL 모델 설정에서 적을 수 있습니다.</p>' : ""}</section>
  <section><h3>미리보기 <small class="hint">최대 50행</small></h3>${p?.result ? dataTable(p.result.rows, p.result.columns, { caption: `${d.id} 미리보기` }) : p?.error ? `<div class="callout error">${icon("alert")}<div><p>${esc(p.error)}</p></div></div>` : '<p class="live-note"><span class="pulse"></span>불러오는 중…</p>'}</section></article>`;
}

function catalogTab() {
  const { state, ui } = store;
  if (!state.datasets.length)
    return emptyState("데이터가 도착할 자리예요", "워크플로를 실행하면 raw·staging·mart·graph 데이터셋이 자동으로 등록됩니다.", button("샘플 워크플로 실행", "ds-run-sample", { primary: true, icon: "play" }), "database");
  if (!state.datasets.some((d) => d.id === ui.datasetId)) ui.datasetId = (state.datasets.find((d) => d.layer === "mart") ?? state.datasets[0]).id;
  return `<div class="split">${catalog()}${detail(state.datasets.find((d) => d.id === ui.datasetId))}</div>`;
}

function sqlTab() {
  const { ui, state } = store;
  const q = ui.sql ?? {};
  const tables = state.datasets.map((d) => d.id);
  const sample = state.datasets.find((d) => d.layer === "mart")?.id ?? state.datasets[0]?.id;
  return `<section class="surface sql-console"><form id="sql-form"><div class="section-toolbar"><div><h2>SQL 콘솔</h2><p>raw · staging · mart · graph 스키마를 읽기 전용으로 조회합니다. SELECT 한 문장만 실행됩니다.</p></div><div class="row-actions"><label class="inline-field"><span>최대 행</span><select name="limit">${[50, 200, 1000].map((n) => `<option ${Number(q.limit ?? 200) === n ? "selected" : ""}>${n}</option>`).join("")}</select></label><button class="btn primary" type="submit" ${q.loading ? "disabled" : ""}>${icon("play")}<span>${q.loading ? "실행 중…" : "실행"}</span></button></div></div><label for="sql-input" class="sr-only">SQL</label><textarea id="sql-input" name="sql" class="code" rows="8" spellcheck="false" placeholder="${esc(sample ? `select * from ${sample} limit 20` : "select 1")}">${esc(q.text ?? "")}</textarea><p class="hint">Ctrl/⌘ + Enter로 실행 · 사용할 수 있는 테이블: ${tables.length ? tables.map((t) => `<button type="button" class="chip mono small" data-action="ds-sql-insert" data-text="${esc(t)}">${esc(t)}</button>`).join(" ") : "아직 없음"}</p></form><div id="sql-result">${
    q.error ? `<div class="callout error" role="alert">${icon("alert")}<div><strong>실행하지 못했습니다</strong><p>${esc(q.error)}</p></div></div>` : q.result ? `<p class="hint">${fmt(q.result.rows.length)}행${q.result.tables?.length ? ` · 사용한 테이블: ${q.result.tables.map(esc).join(", ")}` : ""}</p>${dataTable(q.result.rows, q.result.columns, { limit: 1000, caption: "질의 결과" })}` : ""
  }</div></section>`;
}

function render() {
  const tab = store.ui.datasetsTab ?? "catalog";
  return `${pageHeading("KNOW YOUR DATA", "데이터셋", "실행으로 만들어진 모든 테이블의 출처, 품질 테스트, 컬럼 설명, 실제 값을 확인합니다.")}${tabs("datasets", [["catalog", "카탈로그", "database"], ["sql", "SQL 콘솔", "terminal"]], tab)}<div role="tabpanel">${tab === "sql" ? sqlTab() : catalogTab()}</div>`;
}

function filterCatalog(value) {
  const q = value.trim().toLowerCase();
  for (const li of $$(".catalog li")) li.hidden = Boolean(q) && !li.dataset.search.includes(q);
  for (const group of $$(".catalog-group")) group.hidden = !$$("li:not([hidden])", group).length;
}

export default {
  render,
  mount() {
    if (store.ui.datasetSearch) filterCatalog(store.ui.datasetSearch);
  },
  actions: {
    "ds-open": (el) => {
      $("#dialog").open && $("#dialog").close();
      store.ui.datasetId = el.dataset.id;
      store.ui.datasetsTab = "catalog";
      navigate("datasets");
      $("#ds-title")?.focus?.();
    },
    "ds-lineage": (el) => navigate("graph", { graphTab: "lineage", lineageTarget: el.dataset.id }),
    "ds-run-sample": async (el) => {
      el.disabled = true;
      await runSample();
    },
    "ds-sql-insert": (el) => {
      const area = $("#sql-input");
      if (!area.value.trim()) area.value = `select *\nfrom ${el.dataset.text}\nlimit 20`;
      else area.setRangeText(el.dataset.text, area.selectionStart, area.selectionEnd, "end");
      area.focus();
    },
  },
  submit: {
    "sql-form": async (form, values) => {
      const sql = values.sql.trim() || form.querySelector("textarea").placeholder;
      store.ui.sql = { text: sql, limit: Number(values.limit), loading: true };
      rerender();
      try {
        store.ui.sql = { ...store.ui.sql, loading: false, result: await api("/query", { json: { sql, limit: Number(values.limit) } }) };
      } catch (error) {
        store.ui.sql = { ...store.ui.sql, loading: false, error: error.message };
      }
      rerender();
      $("#sql-input")?.focus();
    },
  },
  input(e) {
    if (e.target.id === "dataset-search") {
      store.ui.datasetSearch = e.target.value;
      filterCatalog(e.target.value);
      return true;
    }
    if (e.target.id === "sql-input") {
      store.ui.sql = { ...store.ui.sql, text: e.target.value };
      return true;
    }
    return false;
  },
  keydown(e) {
    if (e.target.id === "sql-input" && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      e.target.form.requestSubmit();
      return true;
    }
    return false;
  },
};

