import { $, $$, api, badge, bytes, closeDialog, dataTable, date, dialogHead, esc, fmt, glossary, icon, insertAtCursor, modal, navigate, rerender, store, toast, uploadFile } from "../lib.js";
import { isActive, latestRun } from "./runs.js";
import { CONFLICT_HINT, ancestors, current, descendants, editable, externalModels, externalOwners, getPath, nodeById, outputOf, setPath, sqlDependencies, takenNames, uniqueName } from "./wf-model.js";

export const TYPES = {
  source: { name: "원천", en: "SOURCE", icon: "globe", color: "blue", hint: "파일·API·DB·크롤러에서 데이터를 가져와 raw 테이블에 적재" },
  model: { name: "SQL 모델", en: "MODEL", icon: "code", color: "amber", hint: "SELECT 문으로 정제·집계한 staging/mart 테이블" },
  graph: { name: "지식 그래프", en: "GRAPH", icon: "graph", color: "violet", hint: "마트 테이블을 엔티티와 관계로 바꿔 챗봇이 탐색" },
};

export const SOURCE_KINDS = {
  sample: { label: "내장 샘플", icon: "sparkle", text: "설치 없이 바로 체험할 수 있는 예제 데이터" },
  file: { label: "파일 업로드", icon: "file", text: "CSV · JSON · JSONL · Parquet 파일" },
  http: { label: "HTTP API", icon: "globe", text: "웹 API에서 JSON 응답을 받아오기" },
  postgres: { label: "PostgreSQL", icon: "database", text: "회사 Postgres의 테이블 또는 SQL 결과" },
  mysql: { label: "MySQL", icon: "database", text: "MySQL의 테이블 또는 SQL 결과" },
  sqlite: { label: "SQLite 파일", icon: "database", text: ".db 파일을 올리고 테이블 선택" },
  crawler: { label: "Python 크롤러", icon: "bug", text: "등록한 크롤러 코드를 실행해 수집" },
};

const OPTIONAL = new Set(["config.connectionId", "config.recordsPath", "config.description", "config.query", "config.sourceTable", "config.url"]);
const KIND_KEYS = ["sample", "uploadId", "url", "recordsPath", "connectionId", "pagination", "sourceTable", "query", "crawlerId", "params", "timeoutSeconds"];
const TEST_TYPES = {
  not_null: "값이 비어 있지 않음 (not_null)",
  unique: "값이 중복되지 않음 (unique)",
  accepted_values: "허용된 값만 있음 (accepted_values)",
  min_rows: "최소 행 수 (min_rows)",
};

const fid = (path) => `f-${path.replace(/[^a-z0-9]+/gi, "-")}`;
const optional = '<span class="optional">선택</span>';

function field(label, control, { hint = "", path = "", optional: opt = false, cls = "" } = {}) {
  return `<div class="field ${cls}"><label${path ? ` for="${fid(path)}"` : ""}>${label}${opt ? ` ${optional}` : ""}</label>${control}${hint ? `<p class="hint"${path ? ` id="${fid(path)}-hint"` : ""}>${hint}</p>` : ""}</div>`;
}

function input(path, value, attrs = "") {
  return `<input id="${fid(path)}" data-field="${esc(path)}" value="${esc(value ?? "")}" ${attrs} aria-describedby="${fid(path)}-hint">`;
}

function select(path, value, options, attrs = "") {
  return `<select id="${fid(path)}" data-field="${esc(path)}" ${attrs}>${options
    .map(([v, l, disabled]) => `<option value="${esc(v)}" ${String(v) === String(value ?? "") ? "selected" : ""} ${disabled ? "disabled" : ""}>${esc(l)}</option>`)
    .join("")}</select>`;
}

const columnsOf = (datasetId) => {
  const fromState = store.state.datasets.find((d) => d.id === datasetId)?.columns?.map((c) => c.name);
  const fromSuggest = store.ui.suggest?.result?.tables?.find((t) => t.id === datasetId)?.columns;
  return (fromState ?? fromSuggest ?? []).filter((c) => !c.startsWith("_tide_"));
};

function columnPicker(path, value, datasetId, { allowEmpty = false } = {}) {
  const cols = columnsOf(datasetId);
  if (!cols.length) return input(path, value, 'placeholder="컬럼 이름" spellcheck="false"');
  const options = [...(allowEmpty ? [["", "(없음)"]] : [["", "컬럼 선택", true]]), ...cols.map((c) => [c, c])];
  if (value && !cols.includes(value)) options.push([value, `${value} (현재 테이블에 없음)`]);
  return select(path, value, options);
}

// Inline warning for names another workflow already produces; refreshed live while typing.
function conflictText(node, path) {
  const owners = externalOwners();
  const entity = path.match(/^config\.entities\.(\d+)\.name$/);
  if (entity) {
    const name = node.config.entities?.[Number(entity[1])]?.name;
    const owner = name && owners.entities.get(name);
    return owner ? `엔티티 이름 '${name}'은 '${owner}' 워크플로의 그래프에서 이미 사용 중입니다.` : "";
  }
  if (node.type === "source" && path === "config.table") {
    const owner = node.config.table && owners.outputs.get(outputOf(node));
    return owner ? `raw.${node.config.table} 테이블은 '${owner}' 워크플로가 이미 만들고 있습니다.` : "";
  }
  if (node.type === "model" && (path === "config.name" || path === "config.layer")) {
    if (!node.config.name) return "";
    const owner = owners.models.get(node.config.name) ?? owners.outputs.get(outputOf(node));
    return owner ? `모델 이름 '${node.config.name}'(${outputOf(node)})은 '${owner}' 워크플로에서 이미 사용 중입니다.` : "";
  }
  return "";
}

function conflictSlot(node, path, slot = path) {
  const text = conflictText(node, path);
  return `<div class="field-warn" id="${fid(slot)}-warn" aria-live="polite">${text ? `${icon("alert")}<p><strong>${esc(text)}</strong> ${esc(CONFLICT_HINT)}</p>` : ""}</div>`;
}

function updateConflict(node, path) {
  const slot = path === "config.layer" ? "config.name" : path;
  const el = document.getElementById(`${fid(slot)}-warn`);
  if (el) el.outerHTML = conflictSlot(node, slot);
}

// ---------- source ----------

function uploadList(node, formats) {
  const uploads = store.state.uploads.filter((u) => formats.includes(u.format));
  if (!uploads.length) return '<p class="hint">아직 올린 파일이 없습니다.</p>';
  return `<fieldset class="choice-list"><legend class="sr-only">업로드한 파일 선택</legend>${uploads
    .map(
      (u) =>
        `<label class="choice-row"><input type="radio" name="uploadId" data-field="config.uploadId" value="${esc(u.id)}" ${node.config.uploadId === u.id ? "checked" : ""}><span><strong>${esc(u.name)}</strong><small>${u.format.toUpperCase()} · ${bytes(u.size)} · ${date(u.createdAt)}</small></span></label>`,
    )
    .join("")}</fieldset>`;
}

function dropzone(accept, text) {
  return `<label class="dropzone" data-dropzone>${icon("upload")}<strong>파일을 끌어 놓거나 눌러서 선택</strong><span>${text}</span><input type="file" class="sr-only" accept="${accept}" data-upload-input></label><p class="upload-status" role="status" aria-live="polite"></p>`;
}

function connectionSelect(node, type, { optional: opt = false } = {}) {
  const list = store.state.connections.filter((c) => c.type === type);
  if (!list.length && !opt)
    return `<div class="callout">${icon("plug")}<div><strong>${type === "postgres" ? "PostgreSQL" : "MySQL"} 연결이 없습니다</strong><p>주소와 계정을 '원천 관리 → 연결'에 먼저 등록하세요. 비밀번호는 별도 파일에 안전하게 보관됩니다.</p><button type="button" class="btn small" data-action="ne-go-sources" data-tab="connections">${icon("plus")}<span>연결 만들기</span></button></div></div>`;
  const options = [...(opt ? [["", "연결 없이 공개 주소 사용"]] : [["", "연결 선택", true]]), ...list.map((c) => [c.id, `${c.name}${c.status === "connected" ? " · 확인됨" : c.status === "failed" ? " · 실패" : ""}`])];
  return field("연결", select("config.connectionId", node.config.connectionId ?? "", options, 'data-rerender="1"'), {
    path: "config.connectionId",
    optional: opt,
    hint: opt ? "토큰이 필요한 API라면 연결에 인증 정보를 저장하고 선택하세요. 주소를 경로만 써도 됩니다." : "",
  });
}

function sourceKindFields(node) {
  const c = node.config;
  const caps = store.state.capabilities || {};
  switch (c.kind) {
    case "sample":
      return field("샘플 데이터", select("config.sample", c.sample, Object.entries(caps.samples || {}).map(([k, l]) => [k, l])), {
        path: "config.sample",
        hint: "커머스 예제 데이터입니다. 실제 회사 데이터가 아니며 실행 시 실제로 적재됩니다.",
      });
    case "file":
      return `${dropzone(".csv,.json,.jsonl,.ndjson,.parquet", "CSV · JSON · JSONL · Parquet · 최대 50MB")}<div class="field"><span class="label">사용할 파일</span>${uploadList(node, ["csv", "json", "jsonl", "parquet"])}</div>`;
    case "sqlite":
      return `${dropzone(".db,.sqlite,.sqlite3", "SQLite 데이터베이스 파일 · 최대 50MB")}<div class="field"><span class="label">사용할 파일</span>${uploadList(node, ["sqlite"])}</div>${field("읽을 테이블", input("config.sourceTable", c.sourceTable, 'placeholder="예: orders" spellcheck="false"'), { path: "config.sourceTable" })}`;
    case "http": {
      const conn = store.state.connections.find((x) => x.id === c.connectionId);
      const paged = c.pagination?.type === "page";
      return `${connectionSelect(node, "http", { optional: true })}${field(
        conn ? "경로" : "API 주소",
        input("config.url", c.url, `placeholder="${conn ? "/v1/products" : "https://api.example.com/products"}" spellcheck="false"`),
        { path: "config.url", hint: conn ? `연결 주소 <code>${esc(conn.url)}</code> 뒤에 붙습니다.` : caps.allowPrivateNetwork ? "사내 주소도 허용되어 있습니다." : "공개 HTTPS 주소만 허용됩니다. 사내 API는 TIDE_ALLOW_PRIVATE_NETWORK=1로 실행해야 합니다." },
      )}${field("레코드 배열 위치", input("config.recordsPath", c.recordsPath, 'placeholder="예: data.items" spellcheck="false"'), {
        path: "config.recordsPath",
        optional: true,
        hint: "응답 JSON 안에서 행 목록이 있는 경로입니다. 비우면 배열 자체나 data·items·results를 자동으로 찾습니다.",
      })}<fieldset class="subsection"><legend><label class="check"><input type="checkbox" data-pagination ${paged ? "checked" : ""}> 여러 페이지 가져오기</label></legend>${
        paged
          ? `<div class="grid-3">${field("페이지 파라미터", input("config.pagination.param", c.pagination.param, 'placeholder="page"'), { path: "config.pagination.param" })}${field("시작 번호", input("config.pagination.start", c.pagination.start, 'type="number" min="0" data-kind="int"'), { path: "config.pagination.start" })}${field("최대 페이지", input("config.pagination.maxPages", c.pagination.maxPages, 'type="number" min="1" max="100" data-kind="int"'), { path: "config.pagination.maxPages" })}</div><p class="hint">?page=1, ?page=2 … 순서로 요청하고, 빈 페이지가 오거나 최대 페이지에 닿으면 멈춥니다.</p>`
          : '<p class="hint">API가 페이지 번호로 나눠서 응답할 때 켜세요.</p>'
      }</fieldset>`;
    }
    case "postgres":
    case "mysql": {
      const useQuery = store.ui.dbMode?.[node.id] ?? (c.query ? "query" : "table");
      const tables = store.ui.connTests?.[c.connectionId]?.tables;
      return `${connectionSelect(node, c.kind)}<fieldset class="segmented"><legend class="label">무엇을 읽을까요?</legend><label><input type="radio" name="dbmode" value="table" data-dbmode ${useQuery === "table" ? "checked" : ""}><span>테이블 전체</span></label><label><input type="radio" name="dbmode" value="query" data-dbmode ${useQuery === "query" ? "checked" : ""}><span>SQL 질의 결과</span></label></fieldset>${
        useQuery === "table"
          ? `${field("원본 테이블", `${input("config.sourceTable", c.sourceTable, `placeholder="예: public.orders" spellcheck="false" list="db-tables"`)}${tables?.length ? `<datalist id="db-tables">${tables.map((t) => `<option value="${esc(typeof t === "string" ? t : t.name ?? JSON.stringify(t))}">`).join("")}</datalist>` : ""}`, { path: "config.sourceTable", hint: tables?.length ? "연결 테스트에서 확인한 테이블을 자동 완성으로 고를 수 있습니다." : "원천 관리에서 연결 테스트를 하면 테이블 목록을 자동 완성으로 보여 줍니다." })}`
          : field("SQL 질의", `<textarea class="code" rows="6" id="${fid("config.query")}" data-field="config.query" spellcheck="false" placeholder="select * from orders where created_at > now() - interval '7 days'">${esc(c.query ?? "")}</textarea>`, { path: "config.query", hint: "원본 DB에서 그대로 실행됩니다. 읽기 전용 계정을 쓰세요." })
      }`;
    }
    case "crawler": {
      const crawlers = store.state.crawlers;
      const params = store.ui.paramsDraft?.[node.id] ?? JSON.stringify(c.params ?? {}, null, 2);
      return `${caps.python ? "" : `<div class="callout warn">${icon("alert")}<div><strong>이 환경에는 Python이 없습니다</strong><p>크롤러 원천은 저장할 수 있지만 실행하면 실패합니다. Docker 이미지로 실행하면 Python이 포함됩니다.</p></div></div>`}${field(
        "크롤러",
        crawlers.length ? select("config.crawlerId", c.crawlerId ?? "", [["", "크롤러 선택", true], ...crawlers.map((k) => [k.id, `${k.name} · v${k.version}`])]) : '<p class="hint">등록된 크롤러가 없습니다.</p>',
        { path: "config.crawlerId", hint: '<button type="button" class="link" data-action="ne-go-sources" data-tab="crawlers">크롤러 코드 보기·관리</button> · 실행할 때마다 가장 최근 버전을 사용합니다.' },
      )}${field("실행 파라미터 (JSON)", `<textarea class="code" rows="4" id="f-params" data-params spellcheck="false">${esc(params)}</textarea>`, {
        hint: '크롤러는 환경 변수 TIDE_PARAMS로 이 값을 받습니다. 예: {"keyword": "헤드폰"}',
      })}<p class="field-error" id="params-error" role="alert"></p>${field("시간 제한(초)", input("config.timeoutSeconds", c.timeoutSeconds, 'type="number" min="1" max="3600" placeholder="300" data-kind="int"'), { path: "config.timeoutSeconds", optional: true, hint: "기본 300초, 최대 3600초입니다." })}`;
    }
    default:
      return "";
  }
}

function sourceSection(node) {
  const c = node.config;
  return `<section class="editor-section"><h3>어디에서 가져올까요?</h3><div class="kind-grid" role="radiogroup" aria-label="원천 종류">${Object.entries(SOURCE_KINDS)
    .map(
      ([k, v]) =>
        `<label class="kind-card ${c.kind === k ? "active" : ""}"><input type="radio" name="kind" value="${k}" data-kind-pick ${c.kind === k ? "checked" : ""}><span class="kind-icon">${icon(v.icon)}</span><strong>${v.label}</strong><small>${v.text}</small></label>`,
    )
    .join("")}</div><div class="kind-fields">${sourceKindFields(node)}</div></section><section class="editor-section"><h3>어디에 적재할까요?</h3>${field(
    "적재 테이블",
    `<div class="prefixed"><span>raw.</span>${input("config.table", c.table, 'pattern="[a-z_][a-z0-9_]*" spellcheck="false" autocomplete="off"')}</div>`,
    { path: "config.table", hint: "영문 소문자·숫자·밑줄만 씁니다. SQL 모델에서 <code>{{ source('" + esc(c.table || "이름") + "') }}</code>로 참조합니다." },
  )}${conflictSlot(node, "config.table")}<fieldset class="segmented"><legend class="label">적재 방식</legend><label><input type="radio" name="mode" value="replace" data-field="config.mode" ${c.mode !== "append" ? "checked" : ""}><span>교체 <small>매번 새로 덮어쓰기</small></span></label><label><input type="radio" name="mode" value="append" data-field="config.mode" ${c.mode === "append" ? "checked" : ""}><span>추가 <small>이전 행 뒤에 누적</small></span></label></fieldset></section>`;
}

// ---------- model ----------

function refChips(wf, node) {
  const up = [...ancestors(wf, node.id)].map((id) => nodeById(id, wf)).filter((n) => n && n.type !== "graph");
  const chips = up.map((n) => (n.type === "source" ? `{{ source('${n.config.table}') }}` : `{{ ref('${n.config.name}') }}`));
  const external = externalModels();
  return `<div class="ref-box"><p class="hint">${icon("info")} 앞 단계 테이블은 <code>{{ source('원천 테이블') }}</code>, 다른 모델은 <code>{{ ref('모델 이름') }}</code>로 참조합니다. 누르면 커서 위치에 넣습니다.</p>${
    chips.length ? `<div class="chips">${chips.map((t) => `<button type="button" class="chip mono" data-action="ne-insert" data-text="${esc(t)}">${esc(t)}</button>`).join("")}</div>` : '<p class="hint warn-text">이 작업 앞에 연결된 원천·모델이 없습니다. 캔버스에서 앞 단계를 연결하세요.</p>'
  }${external.length ? `<details><summary>다른 워크플로에서 쓸 수 있는 모델 <span class="count">${external.length}</span></summary><div class="chips">${external.map((m) => `<button type="button" class="chip mono" data-action="ne-insert" data-text="{{ ref('${esc(m.name)}') }}" title="${esc(m.workflow)}">{{ ref('${esc(m.name)}') }}</button>`).join("")}</div></details>` : ""}<div id="ref-warnings" aria-live="polite">${refWarnings(wf, node)}</div></div>`;
}

function refWarnings(wf, node) {
  const up = ancestors(wf, node.id);
  const external = new Set(externalModels().map((m) => m.name));
  const unlinked = [];
  const missing = [];
  for (const dep of sqlDependencies(node.config.sql)) {
    const producer = wf.nodes.find((n) => n.id !== node.id && (dep.fn === "source" ? n.type === "source" && n.config.table === dep.name : n.type === "model" && n.config.name === dep.name));
    if (producer && !up.has(producer.id)) unlinked.push(producer);
    else if (!producer && !(dep.fn === "ref" && external.has(dep.name)) && !(dep.fn === "source" && store.state.datasets.some((d) => d.id === `raw.${dep.name}`))) missing.push(`${dep.fn}('${dep.name}')`);
  }
  const unique = [...new Map(unlinked.map((n) => [n.id, n])).values()];
  return `${unique.length ? `<div class="callout warn">${icon("link")}<div><strong>SQL에서 쓰지만 아직 선으로 연결하지 않은 작업</strong><p>${unique.map((n) => esc(n.label)).join(", ")}</p><button type="button" class="btn small" data-action="ne-link-refs">${icon("link")}<span>SQL대로 연결선 자동 추가</span></button></div></div>` : ""}${missing.length ? `<div class="callout error">${icon("alert")}<div><strong>찾을 수 없는 참조</strong><p class="mono">${missing.map(esc).join(", ")}</p></div></div>` : ""}`;
}

function previewBlock(node) {
  const p = store.ui.preview?.nodeId === node.id ? store.ui.preview : null;
  if (!p) return "";
  if (p.loading) return '<p class="live-note" role="status"><span class="pulse"></span>현재 편집 중인 SQL로 미리보기를 실행하는 중…</p>';
  if (p.error) {
    const notBuilt = /없습니다/.test(p.error);
    const running = isActive(latestRun(store.ui.workflowId));
    return `<div class="callout error" role="alert">${icon("alert")}<div><strong>미리보기 실패</strong><p>${esc(p.error)}</p>${
      notBuilt
        ? `<p class="hint">미리보기는 앞 단계가 한 번 실행되어 만들어진 테이블을 읽습니다. 저장하고 실행한 뒤 미리보기를 다시 누르세요.</p><button type="button" class="btn small primary" data-action="ne-save-run" ${running ? "disabled" : ""}>${icon("play")}<span>${running ? "실행 중…" : "저장하고 실행하기"}</span></button>`
        : ""
    }</div></div>`;
  }
  return `<div class="preview-result"><p class="hint">${icon("check")} 저장하지 않고 실행한 결과 · 최대 50행 · ${fmt(p.result.rows.length)}행 표시</p>${dataTable(p.result.rows, p.result.columns, { limit: 50, caption: "SQL 미리보기" })}<details><summary>실제로 실행된 SQL</summary><pre class="log-block">${esc(p.result.compiledSql)}</pre></details></div>`;
}

function testsEditor(node) {
  const tests = node.config.tests ?? [];
  return `<section class="editor-section"><div class="section-head"><h3>데이터 테스트</h3><button type="button" class="btn small" data-action="ne-add-test">${icon("plus")}<span>테스트 추가</span></button></div><p class="hint">실행할 때마다 결과를 검사합니다. 하나라도 실패하면 이 작업은 실패로 기록되고 기존 테이블은 그대로 유지됩니다.</p>${
    tests.length
      ? `<ul class="rows">${tests
          .map((t, i) => {
            const base = `config.tests.${i}`;
            return `<li class="row-card"><div class="grid-2">${field("검사", select(`${base}.type`, t.type, Object.entries(TEST_TYPES), 'data-rerender="1"'), { path: `${base}.type` })}${
              t.type === "min_rows"
                ? field("최소 행 수", input(`${base}.min`, t.min ?? 1, 'type="number" min="0" data-kind="int"'), { path: `${base}.min` })
                : field("컬럼", input(`${base}.column`, t.column, 'placeholder="예: sku 또는 sku, date" spellcheck="false"'), { path: `${base}.column` })
            }</div>${t.type === "accepted_values" ? field("허용 값 (쉼표로 구분)", input(`${base}.values`, (t.values ?? []).join(", "), 'data-kind="list" placeholder="예: VIP, 일반, 신규"'), { path: `${base}.values` }) : ""}<button type="button" class="icon-btn remove" data-action="ne-remove-item" data-list="config.tests" data-index="${i}" aria-label="테스트 ${i + 1} 삭제">${icon("trash")}</button></li>`;
          })
          .join("")}</ul>`
      : '<p class="empty-inline">테스트가 없습니다. 키 컬럼에 unique, 필수 컬럼에 not_null을 추천합니다.</p>'
  }</section>`;
}

function columnsEditor(node) {
  const cols = node.config.columns ?? [];
  const known = store.ui.preview?.nodeId === node.id && store.ui.preview.result ? store.ui.preview.result.columns.map((c) => c.name) : columnsOf(outputOf(node));
  const missing = known.filter((name) => !cols.some((c) => c.name === name));
  return `<section class="editor-section"><div class="section-head"><h3>컬럼 설명과 동의어</h3><div class="row-actions">${missing.length ? `<button type="button" class="btn small" data-action="ne-fill-columns">${icon("download")}<span>컬럼 ${missing.length}개 불러오기</span></button>` : ""}<button type="button" class="btn small" data-action="ne-add-column">${icon("plus")}<span>추가</span></button></div></div><p class="hint">${icon("chat")} AI 챗봇은 질문의 단어를 동의어로 컬럼에 연결합니다. 예: <code>price</code>에 "가격, 판매가"를 넣으면 "평균 가격은?"에 답할 수 있습니다.</p>${
    cols.length
      ? `<ul class="rows">${cols
          .map((c, i) => {
            const base = `config.columns.${i}`;
            return `<li class="row-card"><div class="grid-3">${field("컬럼", input(`${base}.name`, c.name, 'spellcheck="false"'), { path: `${base}.name` })}${field("설명", input(`${base}.description`, c.description, 'placeholder="예: 최신 판매 가격(원)"'), { path: `${base}.description` })}${field("동의어 (쉼표로 구분)", input(`${base}.synonyms`, (c.synonyms ?? []).join(", "), 'data-kind="list" placeholder="예: 가격, 판매가"'), { path: `${base}.synonyms` })}</div><button type="button" class="icon-btn remove" data-action="ne-remove-item" data-list="config.columns" data-index="${i}" aria-label="${esc(c.name || "컬럼")} 설명 삭제">${icon("trash")}</button></li>`;
          })
          .join("")}</ul>`
      : `<p class="empty-inline">${known.length ? "'컬럼 불러오기'로 결과 컬럼을 가져와 설명을 적어 보세요." : "미리보기나 실행을 한 번 하면 결과 컬럼을 불러올 수 있습니다."}</p>`
  }</section>`;
}

function modelSection(wf, node) {
  const c = node.config;
  return `<section class="editor-section"><h3>모델 정보</h3><div class="grid-2">${field("모델 이름", input("config.name", c.name, 'pattern="[a-z_][a-z0-9_]*" spellcheck="false" autocomplete="off"'), { path: "config.name", hint: "영문 소문자·숫자·밑줄" })}${field(
    "계층",
    select("config.layer", c.layer, [
      ["staging", "staging · 정제 단계"],
      ["mart", "mart · 분석·챗봇용 결과"],
    ]),
    { path: "config.layer", hint: "staging은 정제 단계, mart는 분석·챗봇이 읽는 결과입니다." },
  )}</div>${conflictSlot(node, "config.name")}<div class="grid-2">${field("만들 형태", select("config.materialized", c.materialized ?? "table", [["table", "테이블 (결과를 저장)"], ["view", "뷰 (조회할 때 계산)"]]), { path: "config.materialized" })}<div class="field"><span class="label">결과 위치</span><p class="mono output-id">${esc(outputOf(node))}</p></div></div>${field("설명", input("config.description", c.description, 'placeholder="이 모델이 무엇을 담는지 한 줄로"'), { path: "config.description", optional: true })}</section><section class="editor-section"><div class="section-head"><h3>SQL</h3><button type="button" class="btn small" data-action="ne-preview" ${store.ui.preview?.loading ? "disabled" : ""}>${icon("play")}<span>미리보기</span></button></div><textarea class="code sql" rows="12" id="f-sql" data-field="config.sql" spellcheck="false" aria-label="SELECT SQL" aria-describedby="sql-hint">${esc(c.sql ?? "")}</textarea><p class="hint" id="sql-hint">SELECT 또는 WITH로 시작하는 질의 하나만 쓸 수 있습니다. Tab 키는 들여쓰기, Shift+Tab은 다음 칸으로 이동합니다.</p>${refChips(wf, node)}<div id="preview-slot">${previewBlock(node)}</div></section>${testsEditor(node)}${columnsEditor(node)}`;
}

// ---------- graph ----------

function graphTables(wf, node) {
  const up = [...ancestors(wf, node.id)].map((id) => nodeById(id, wf)).filter((n) => n && n.type !== "graph").map(outputOf);
  const produced = new Set(wf.nodes.map(outputOf).filter(Boolean));
  const others = store.state.datasets.filter((d) => ["raw", "staging", "mart"].includes(d.layer) && !produced.has(d.id)).map((d) => d.id);
  return { up, others };
}

function tableSelect(path, value, tables) {
  const options = [["", "테이블 선택", true], ...tables.up.map((t) => [t, `${t} · 앞 단계`]), ...tables.others.map((t) => [t, `${t} · 기존 데이터`])];
  if (value && ![...tables.up, ...tables.others].includes(value)) options.push([value, `${value} · 연결 필요`]);
  return select(path, value, options, 'data-rerender="1"');
}

function suggestBlock(node) {
  const s = store.ui.suggest?.nodeId === node.id ? store.ui.suggest : null;
  if (!s) return "";
  if (s.loading) return '<p class="live-note" role="status"><span class="pulse"></span>테이블 모양을 분석하는 중…</p>';
  if (s.error) return `<div class="callout error" role="alert">${icon("alert")}<div><strong>제안을 만들지 못했습니다</strong><p>${esc(s.error)}</p></div></div>`;
  const { entities, relations } = s.result;
  if (!entities.length) return `<div class="callout">${icon("info")}<div><strong>제안할 매핑이 없습니다</strong><p>키 후보(모두 유일한 id, *_id, sku, code 컬럼)가 있는 실행된 테이블이 필요합니다.</p></div></div>`;
  const taken = externalOwners().entities;
  const pick = (kind, i, item, text, owner) =>
    `<label class="suggest-row"><input type="checkbox" data-suggest="${kind}" value="${i}" ${s.selected[kind].has(i) ? "checked" : ""}><span><strong>${text}${owner ? ' <span class="taken-tag">이미 사용 중</span>' : ""}</strong><small>${owner ? `'${esc(owner)}' 워크플로의 그래프가 이 이름을 씁니다. 적용하려면 아래에서 이름을 바꾸세요. · ` : ""}${esc(item.reason)}</small></span></label>`;
  const anyTaken = entities.some((e) => taken.has(e.name));
  return `<div class="suggest-box" role="region" aria-label="자동 제안 결과"><p class="hint">${icon("info")} 제안은 테이블의 실제 값 분포로 계산했습니다. 필요한 것만 고르고 적용한 뒤, 아래에서 이름과 한국어 라벨을 다듬으세요. <strong>저장 전까지는 아무것도 바뀌지 않습니다.</strong></p>${anyTaken ? `<p class="callout warn small">${icon("alert")}<span>'이미 사용 중'인 이름은 기본으로 선택하지 않았습니다. ${esc(CONFLICT_HINT)}</span></p>` : ""}<fieldset><legend>엔티티 ${entities.length}</legend>${entities
    .map((e, i) => pick("entities", i, e, `<span class="mono">${esc(e.name)}</span>${e.label && e.label !== e.name ? ` ${esc(e.label)}` : ""} ← ${esc(e.model)}.${esc(e.key)}`, taken.get(e.name)))
    .join("")}</fieldset>${relations.length ? `<fieldset><legend>관계 ${relations.length}</legend>${relations.map((r, i) => pick("relations", i, r, `<span class="mono">${esc(r.from.entity)} -[${esc(r.type)}]→ ${esc(r.to.entity)}</span>`)).join("")}</fieldset>` : ""}<div class="row-actions end"><button type="button" class="btn small" data-action="ne-suggest-cancel">닫기</button><button type="button" class="btn small primary" data-action="ne-suggest-apply">${icon("check")}<span>선택 항목 적용</span></button></div></div>`;
}

function graphSection(wf, node) {
  const c = node.config;
  const tables = graphTables(wf, node);
  const names = (c.entities ?? []).map((e) => e.name).filter(Boolean);
  const nameSet = new Set(names);
  const entityOptions = [["", "엔티티 선택", true], ...(c.entities ?? []).filter((e) => e.name).map((e) => [e.name, e.label && e.label !== e.name ? `${e.label} · ${e.name}` : e.name])];
  const endpointSelect = (path, value) => select(path, value, value && !nameSet.has(value) ? [...entityOptions, [value, `${value} (엔티티 목록에 없음)`]] : entityOptions, 'data-rerender="1"');
  return `<section class="editor-section"><div class="callout violet">${icon("graph")}<div><strong>표를 그래프로 바꿉니다</strong><p>엔티티는 "상품", "고객"처럼 하나하나가 노드가 되는 대상이고, 관계는 "고객 —주문함→ 주문"처럼 노드를 잇는 선입니다. 챗봇은 이 그래프를 따라가며 답의 근거를 찾습니다.</p></div></div><div class="section-head"><h3>자동 제안</h3><button type="button" class="btn small" data-action="ne-suggest" ${store.ui.suggest?.loading ? "disabled" : ""}>${icon("sparkle")}<span>자동 제안</span></button></div><p class="hint">앞 단계 테이블(${tables.up.filter((t) => !t.startsWith("raw.")).map(esc).join(", ") || "없음 — 마트 전체 사용"})을 분석합니다. 테이블이 한 번 실행되어 있어야 합니다.</p>${suggestBlock(node)}</section><section class="editor-section"><div class="section-head"><h3>엔티티 <span class="count">${c.entities?.length ?? 0}</span></h3><button type="button" class="btn small" data-action="ne-add-entity">${icon("plus")}<span>엔티티 추가</span></button></div>${
    c.entities?.length
      ? `<ul class="rows">${c.entities
          .map((e, i) => {
            const base = `config.entities.${i}`;
            const cols = columnsOf(e.model);
            return `<li class="row-card"><div class="grid-2">${field("이름 (영문)", input(`${base}.name`, e.name, 'placeholder="Product" spellcheck="false" data-rerender="1"'), { path: `${base}.name`, hint: "대문자로 시작. 바꾸면 이 엔티티를 쓰는 관계도 함께 바뀝니다." })}${field("한국어 라벨", input(`${base}.label`, e.label, 'placeholder="상품"'), { path: `${base}.label`, hint: "챗봇 답변과 그래프 화면에 보이는 이름" })}</div>${conflictSlot(node, `${base}.name`)}${field("원본 테이블", tableSelect(`${base}.model`, e.model, tables), { path: `${base}.model` })}<div class="grid-2">${field("키 컬럼", columnPicker(`${base}.key`, e.key, e.model), { path: `${base}.key`, hint: "노드를 구분하는 값" })}${field("제목 컬럼", columnPicker(`${base}.title`, e.title, e.model, { allowEmpty: true }), { path: `${base}.title`, hint: "화면과 답변에 보이는 이름" })}</div><div class="field"><span class="label">속성으로 담을 컬럼</span>${
              cols.length
                ? `<div class="check-grid">${cols.map((col) => `<label class="check"><input type="checkbox" data-field="${base}.properties" data-kind="checks" value="${esc(col)}" ${e.properties?.includes(col) ? "checked" : ""}>${esc(col)}</label>`).join("")}</div>`
                : input(`${base}.properties`, (e.properties ?? []).join(", "), 'data-kind="list" placeholder="쉼표로 구분: price, date"')
            }</div><button type="button" class="icon-btn remove" data-action="ne-remove-item" data-list="config.entities" data-index="${i}" aria-label="${esc(e.name || "엔티티")} 삭제">${icon("trash")}</button></li>`;
          })
          .join("")}</ul>`
      : '<p class="empty-inline">엔티티가 없습니다. 자동 제안으로 시작하거나 직접 추가하세요. 그래프 작업은 엔티티가 1개 이상 있어야 저장할 수 있습니다.</p>'
  }</section><section class="editor-section"><div class="section-head"><h3>관계 <span class="count">${c.relations?.length ?? 0}</span></h3><button type="button" class="btn small" data-action="ne-add-relation" ${names.length < 1 ? "disabled" : ""}>${icon("plus")}<span>관계 추가</span></button></div>${
    c.relations?.length
      ? `<ul class="rows">${c.relations
          .map((r, i) => {
            const base = `config.relations.${i}`;
            const relName = r.type || r.label || `관계 ${i + 1}`;
            const broken = [
              ["출발", r.from?.entity],
              ["도착", r.to?.entity],
            ].filter(([, v]) => v && !nameSet.has(v));
            const problem = broken.length
              ? `<p class="row-problem" role="alert">${icon("alert")}<span>관계 <b class="mono">${esc(relName)}</b>의 ${broken.map(([side, v]) => `${side} 엔티티 <b class="mono">${esc(v)}</b>`).join(", ")}이(가) 엔티티 목록에 없습니다. 아래에서 다시 고르세요.</span></p>`
              : "";
            return `<li class="row-card ${broken.length ? "invalid" : ""}">${problem}<div class="grid-2">${field("관계 이름 (영문)", input(`${base}.type`, r.type, 'placeholder="IN_CATEGORY" spellcheck="false"'), { path: `${base}.type`, hint: "대문자와 밑줄" })}${field("한국어 라벨", input(`${base}.label`, r.label, 'placeholder="카테고리에 속함"'), { path: `${base}.label` })}</div>${field("원본 테이블", tableSelect(`${base}.model`, r.model, tables), { path: `${base}.model`, hint: "한 행에 출발·도착 키가 함께 있는 테이블" })}<div class="relation-grid"><div class="grid-2">${field("출발 엔티티", endpointSelect(`${base}.from.entity`, r.from?.entity), { path: `${base}.from.entity` })}${field("출발 키 컬럼", columnPicker(`${base}.from.column`, r.from?.column, r.model), { path: `${base}.from.column` })}</div><span class="relation-arrow" aria-hidden="true">${icon("arrow")}</span><div class="grid-2">${field("도착 엔티티", endpointSelect(`${base}.to.entity`, r.to?.entity), { path: `${base}.to.entity` })}${field("도착 키 컬럼", columnPicker(`${base}.to.column`, r.to?.column, r.model), { path: `${base}.to.column` })}</div></div><button type="button" class="icon-btn remove" data-action="ne-remove-item" data-list="config.relations" data-index="${i}" aria-label="${esc(r.type || "관계")} 삭제">${icon("trash")}</button></li>`;
          })
          .join("")}</ul>`
      : '<p class="empty-inline">관계가 없어도 됩니다. 엔티티끼리 이어야 챗봇이 "누가 무엇을 샀는지" 같은 질문에 답할 수 있습니다.</p>'
  }</section>`;
}

// ---------- shared drawer parts ----------

function connectionsSection(wf, node) {
  const label = (id) => esc(nodeById(id, wf)?.label ?? id);
  const inputs = wf.edges.filter((e) => e.target === node.id);
  const outputs = wf.edges.filter((e) => e.source === node.id);
  const blocked = new Set([node.id, ...ancestors(wf, node.id), ...outputs.map((e) => e.target)]);
  const candidates = wf.nodes.filter((n) => !blocked.has(n.id) && n.type !== "source");
  const below = new Set([node.id, ...descendants(wf, node.id), ...inputs.map((e) => e.source)]);
  const upstream = node.type === "source" ? [] : wf.nodes.filter((n) => !below.has(n.id) && n.type !== "graph");
  const item = (e, dir) =>
    `<li>${icon(dir === "in" ? "arrow" : "chevron")}<span>${label(dir === "in" ? e.source : e.target)}</span><button type="button" class="icon-btn" data-action="wf-remove-edge" data-source="${esc(e.source)}" data-target="${esc(e.target)}" aria-label="${label(e.source)}에서 ${label(e.target)}로 가는 연결 삭제">${icon("x")}</button></li>`;
  return `<section class="editor-section"><h3>연결</h3><div class="grid-2"><div><span class="label">앞 단계 (입력)</span>${inputs.length ? `<ul class="link-list">${inputs.map((e) => item(e, "in")).join("")}</ul>` : `<p class="hint">${node.type === "source" ? "원천은 첫 단계라 입력이 없습니다." : "아직 없습니다. 아래에서 앞 단계 작업을 추가하세요."}</p>`}${
    upstream.length
      ? `<div class="inline-form"><label for="ne-prev" class="sr-only">앞 단계 작업 추가</label><select id="ne-prev"><option value="" disabled selected>앞 단계 작업 추가…</option>${upstream.map((n) => `<option value="${esc(n.id)}">${esc(n.label)} · ${TYPES[n.type].name}</option>`).join("")}</select><button type="button" class="btn small" data-action="ne-connect-prev">${icon("plus")}<span>추가</span></button></div>`
      : ""
  }</div><div><span class="label">다음 단계 (출력)</span>${outputs.length ? `<ul class="link-list">${outputs.map((e) => item(e, "out")).join("")}</ul>` : `<p class="hint">${node.type === "graph" ? "지식 그래프는 마지막 단계입니다." : "없음"}</p>`}${
    node.type !== "graph" && candidates.length
      ? `<div class="inline-form"><label for="ne-next" class="sr-only">다음 단계 작업 추가</label><select id="ne-next"><option value="" disabled selected>다음 단계 작업 추가…</option>${candidates.map((n) => `<option value="${esc(n.id)}">${esc(n.label)} · ${TYPES[n.type].name}</option>`).join("")}</select><button type="button" class="btn small" data-action="ne-connect-next">${icon("plus")}<span>추가</span></button></div>`
      : ""
  }</div></div></section>`;
}

function lastRunSection(node) {
  const run = latestRun(store.ui.workflowId);
  const entry = run?.nodes?.find((n) => n.nodeId === node.id);
  if (!entry) return "";
  return `<section class="editor-section"><div class="section-head"><h3>최근 실행</h3>${badge(entry.status)}</div><p class="hint">${date(run.startedAt)} · ${entry.attempts ? `${entry.attempts}회 시도` : ""}${entry.outputRows ? ` · ${fmt(entry.outputRows)}${node.type === "graph" ? "개 노드" : "행"}` : ""}</p>${entry.error ? `<p class="run-error">${icon("alert")}${esc(entry.error)}</p>` : ""}${entry.logs?.length ? `<details><summary>로그 ${entry.logs.length}줄</summary><pre class="log-block">${esc(entry.logs.join("\n"))}</pre></details>` : ""}</section>`;
}

export function openNode(id) {
  const wf = current();
  const node = nodeById(id, wf);
  if (!node) return;
  store.ui.nodeId = id;
  store.ui.selectedId = id;
  const t = TYPES[node.type];
  const body = node.type === "source" ? sourceSection(node) : node.type === "model" ? modelSection(wf, node) : graphSection(wf, node);
  modal(
    `<form id="node-form" data-node="${esc(id)}" novalidate>${dialogHead(`<span class="type-chip ${node.type}">${icon(t.icon)}${t.name}</span> 작업 설정`, "바꾼 내용은 캔버스에 바로 보이고, 워크플로 '저장'을 눌러야 서버에 반영됩니다.")}<div class="glossary-row">${glossary("glossary-drawer")}</div><div class="grid-2 node-basics">${field("작업 이름", input("label", node.label, 'maxlength="120" required'), { path: "label" })}${field(
      "실패 시 재시도",
      select("retries", node.retries ?? 0, [0, 1, 2, 3].map((n) => [n, n ? `${n}회 (2초 간격)` : "재시도 안 함"]), 'data-kind="int"'),
      { path: "retries" },
    )}</div>${body}${connectionsSection(wf, node)}${lastRunSection(node)}<div class="dialog-footer sticky"><button type="button" class="btn danger" data-action="wf-remove-node" data-id="${esc(id)}">${icon("trash")}<span>작업 삭제</span></button><button type="submit" class="btn primary">${icon("check")}<span>완료</span></button></div></form>`,
    { drawer: true, wide: true },
  );
  $("#dialog").dataset.runId = "";
}

// Re-renders the open drawer in place, keeping scroll and the focused field.
export function refreshDrawer() {
  const d = $("#dialog");
  if (!d.open || !$("#node-form", d) || !nodeById(store.ui.nodeId)) return;
  const active = document.activeElement;
  const key = active?.dataset?.field ?? active?.id;
  const scroll = d.scrollTop;
  openNode(store.ui.nodeId);
  d.scrollTop = scroll;
  const target = key && (d.querySelector(`[data-field="${CSS.escape(key)}"]`) ?? d.querySelector(`#${CSS.escape(key)}`));
  (target ?? d).focus?.({ preventScroll: true });
}

function readValue(el) {
  const kind = el.dataset.kind;
  if (kind === "checks") return $$(`input[data-field="${CSS.escape(el.dataset.field)}"]:checked`, $("#dialog")).map((x) => x.value);
  if (kind === "list") return el.value.split(",").map((s) => s.trim()).filter(Boolean);
  if (kind === "int") return el.value === "" ? undefined : Number.parseInt(el.value, 10);
  return el.value;
}

let refTimer;
// Only touch (and create) a draft while the drawer's node still exists; late blur/change events after close are ignored.
const editNode = () => (store.ui.nodeId && nodeById(store.ui.nodeId) ? nodeById(store.ui.nodeId, editable()) : null);

// Relation endpoints that pointed at an entity when its rename started, so every keystroke (even an empty field) carries them along.
const renaming = new WeakMap();
function renameEntity(node, index, value, finished) {
  const entity = node.config.entities?.[index];
  if (!entity) return;
  let endpoints = renaming.get(entity);
  if (!endpoints) {
    endpoints = entity.name ? (node.config.relations ?? []).flatMap((r) => [r.from, r.to]).filter((end) => end?.entity === entity.name) : [];
    renaming.set(entity, endpoints);
  }
  for (const end of endpoints) end.entity = value;
  if (finished) renaming.delete(entity);
}

const ENTITY_NAME = /^config\.entities\.(\d+)\.name$/;

// Handles input/change events from the drawer. Returns true when the event was consumed.
export function handleDrawerEvent(e) {
  const form = e.target.closest?.("#node-form");
  if (!form) return false;
  if (form.dataset.node !== store.ui.nodeId || !nodeById(store.ui.nodeId)) return true;
  const el = e.target;
  if (el.matches("[data-kind-pick]")) {
    if (e.type !== "change") return true;
    const node = editNode();
    for (const k of KIND_KEYS) delete node.config[k];
    node.config.kind = el.value;
    if (el.value === "sample") node.config.sample = Object.keys(store.state.capabilities?.samples || {})[0];
    rerender();
    refreshDrawer();
    return true;
  }
  if (el.matches("[data-pagination]")) {
    const node = editNode();
    if (el.checked) node.config.pagination = { type: "page", param: "page", start: 1, maxPages: 5 };
    else delete node.config.pagination;
    refreshDrawer();
    return true;
  }
  if (el.matches("[data-dbmode]")) {
    const node = editNode();
    store.ui.dbMode = { ...store.ui.dbMode, [node.id]: el.value };
    if (el.value === "table") delete node.config.query;
    else delete node.config.sourceTable;
    refreshDrawer();
    return true;
  }
  if (el.matches("[data-params]")) {
    store.ui.paramsDraft = { ...store.ui.paramsDraft, [store.ui.nodeId]: el.value };
    const error = $("#params-error");
    try {
      const value = el.value.trim() ? JSON.parse(el.value) : {};
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("JSON 객체 형태({ … })로 입력하세요.");
      editNode().config.params = value;
      error.textContent = "";
      el.removeAttribute("aria-invalid");
    } catch (err) {
      error.textContent = `파라미터 JSON 오류: ${err.message}`;
      el.setAttribute("aria-invalid", "true");
    }
    return true;
  }
  if (el.matches("[data-suggest]")) {
    const set = store.ui.suggest.selected[el.dataset.suggest];
    if (el.checked) set.add(Number(el.value));
    else set.delete(Number(el.value));
    return true;
  }
  if (el.matches("[data-upload-input]")) {
    if (e.type === "change" && el.files[0]) uploadIntoNode(el.files[0]);
    return true;
  }
  if (!el.dataset.field) return true;
  const node = editNode();
  const value = readValue(el);
  const entityName = el.dataset.field.match(ENTITY_NAME);
  if (entityName) renameEntity(node, Number(entityName[1]), value, e.type === "change");
  setPath(node, el.dataset.field, value === "" && OPTIONAL.has(el.dataset.field) ? undefined : value);
  updateConflict(node, el.dataset.field);
  if (el.dataset.field === "config.sql") {
    clearTimeout(refTimer);
    refTimer = setTimeout(() => {
      const slot = $("#ref-warnings");
      const n = nodeById(store.ui.nodeId);
      if (slot && n) slot.innerHTML = refWarnings(current(), n);
    }, 350);
  }
  if (e.type === "change") {
    rerender();
    if (el.dataset.rerender || el.type === "radio") refreshDrawer();
  }
  return true;
}

export function tableNameFromFile(fileName) {
  const base = fileName.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "upload";
  return (/^\d/.test(base) ? `t_${base}` : base).slice(0, 63);
}

async function uploadIntoNode(file) {
  const status = $("#dialog .upload-status");
  if (status) status.textContent = `${file.name} 업로드 중…`;
  try {
    const upload = await uploadFile(file);
    const node = editNode();
    if (!node) return;
    node.config.uploadId = upload.id;
    let named = "";
    if (!node.config.table || /^new_source(_\d+)?$/.test(node.config.table)) {
      const taken = takenNames().tables;
      taken.delete(node.config.table);
      for (const name of externalOwners().outputs.keys()) if (name.startsWith("raw.")) taken.add(name.slice(4));
      node.config.table = uniqueName(tableNameFromFile(upload.name), taken).slice(0, 63);
      named = ` 적재 테이블 이름을 raw.${node.config.table}(으)로 정했습니다.`;
    }
    rerender();
    refreshDrawer();
    toast(`${upload.name} 파일을 올렸습니다.${named} 저장하면 이 원천이 사용합니다.`);
  } catch (error) {
    if (status) status.textContent = error.message;
    toast(error.message, true);
  }
}

export function handleDrop(e) {
  const zone = e.target.closest?.("#dialog [data-dropzone]");
  if (!zone) return false;
  e.preventDefault();
  zone.classList.toggle("over", e.type === "dragover");
  if (e.type === "drop" && e.dataTransfer.files[0]) uploadIntoNode(e.dataTransfer.files[0]);
  return true;
}

export const actions = {
  "ne-go-sources": (el) => {
    closeDialog();
    navigate("sources", { sourcesTab: el.dataset.tab });
  },
  "ne-insert": (el) => insertAtCursor($("#f-sql"), el.dataset.text),
  "ne-link-refs": () => {
    const wf = editable();
    const node = nodeById(store.ui.nodeId, wf);
    const up = ancestors(wf, node.id);
    const down = descendants(wf, node.id);
    let added = 0;
    for (const dep of sqlDependencies(node.config.sql)) {
      const producer = wf.nodes.find((n) => n.id !== node.id && (dep.fn === "source" ? n.type === "source" && n.config.table === dep.name : n.type === "model" && n.config.name === dep.name));
      if (!producer || up.has(producer.id) || down.has(producer.id)) continue;
      wf.edges.push({ source: producer.id, target: node.id });
      up.add(producer.id);
      added++;
    }
    rerender();
    refreshDrawer();
    toast(added ? `연결선 ${added}개를 추가했습니다.` : "추가할 수 있는 연결이 없습니다. 순환이 생기는 참조는 직접 확인하세요.", !added);
  },
  "ne-preview": async () => {
    const wf = current();
    const node = nodeById(store.ui.nodeId, wf);
    store.ui.preview = { nodeId: node.id, loading: true };
    refreshDrawer();
    try {
      const result = await api(`/workflows/${encodeURIComponent(wf.id)}/preview`, { json: { nodeId: node.id, sql: node.config.sql, nodes: wf.nodes, edges: wf.edges } });
      store.ui.preview = { nodeId: node.id, result };
    } catch (error) {
      store.ui.preview = { nodeId: node.id, error: error.message };
    }
    refreshDrawer();
    $("#preview-slot")?.scrollIntoView({ block: "nearest" });
  },
  "ne-add-test": () => {
    const node = editNode();
    (node.config.tests ??= []).push({ type: "not_null", column: "" });
    refreshDrawer();
  },
  "ne-add-column": () => {
    const node = editNode();
    (node.config.columns ??= []).push({ name: "", description: "", synonyms: [] });
    refreshDrawer();
  },
  "ne-fill-columns": () => {
    const node = editNode();
    const known = store.ui.preview?.nodeId === node.id && store.ui.preview.result ? store.ui.preview.result.columns.map((c) => c.name) : columnsOf(outputOf(node));
    node.config.columns ??= [];
    for (const name of known) if (!node.config.columns.some((c) => c.name === name)) node.config.columns.push({ name, description: "", synonyms: [] });
    refreshDrawer();
  },
  "ne-remove-item": (el) => {
    const node = editNode();
    getPath(node, el.dataset.list).splice(Number(el.dataset.index), 1);
    rerender();
    refreshDrawer();
  },
  "ne-add-entity": () => {
    const node = editNode();
    (node.config.entities ??= []).push({ name: "", label: "", model: "", key: "", title: "", properties: [] });
    rerender();
    refreshDrawer();
  },
  "ne-add-relation": () => {
    const node = editNode();
    (node.config.relations ??= []).push({ type: "", label: "", model: "", from: { entity: "", column: "" }, to: { entity: "", column: "" } });
    rerender();
    refreshDrawer();
  },
  "ne-suggest": async () => {
    const wf = current();
    const node = nodeById(store.ui.nodeId, wf);
    const tables = graphTables(wf, node).up.filter((t) => !t.startsWith("raw."));
    store.ui.suggest = { nodeId: node.id, loading: true };
    refreshDrawer();
    try {
      const result = await api("/graph/suggest", { json: tables.length ? { tables } : {} });
      const existing = new Set((node.config.entities ?? []).flatMap((e) => [e.name, `${e.model}|${e.key}`]));
      const existingRel = new Set((node.config.relations ?? []).map((r) => r.type));
      const taken = externalOwners().entities;
      store.ui.suggest = {
        nodeId: node.id,
        result,
        selected: {
          entities: new Set(result.entities.map((e, i) => (existing.has(e.name) || existing.has(`${e.model}|${e.key}`) || taken.has(e.name) ? -1 : i)).filter((i) => i >= 0)),
          relations: new Set(result.relations.map((r, i) => (existingRel.has(r.type) ? -1 : i)).filter((i) => i >= 0)),
        },
      };
    } catch (error) {
      store.ui.suggest = { nodeId: node.id, error: error.message };
    }
    refreshDrawer();
  },
  "ne-suggest-cancel": () => {
    store.ui.suggest = null;
    refreshDrawer();
  },
  "ne-suggest-apply": () => {
    const node = editNode();
    const { result, selected } = store.ui.suggest;
    const strip = ({ reason, ...rest }) => rest;
    node.config.entities ??= [];
    node.config.relations ??= [];
    // A suggestion that matches an entity the user already renamed or labelled (same table and key) keeps their name and label.
    const alias = new Map();
    for (const e of node.config.entities) alias.set(`${e.model}|${e.key}`, e.name);
    for (const s of result.entities) {
      const mine = alias.get(`${s.model}|${s.key}`);
      if (mine) alias.set(s.name, mine);
    }
    for (const i of selected.entities) {
      const e = strip(result.entities[i]);
      const at = node.config.entities.findIndex((x) => x.name === e.name || (x.model === e.model && x.key === e.key));
      if (at >= 0) {
        const mine = node.config.entities[at];
        node.config.entities[at] = { ...e, name: mine.name || e.name, label: mine.label || e.label };
      } else node.config.entities.push(e);
    }
    const names = new Set(node.config.entities.map((e) => e.name));
    let skipped = 0;
    for (const i of selected.relations) {
      const r = strip(structuredClone(result.relations[i]));
      r.from.entity = alias.get(r.from.entity) ?? r.from.entity;
      r.to.entity = alias.get(r.to.entity) ?? r.to.entity;
      if (!names.has(r.from.entity) || !names.has(r.to.entity)) {
        skipped++;
        continue;
      }
      const at = node.config.relations.findIndex((x) => x.type === r.type);
      if (at >= 0) node.config.relations[at] = { ...r, label: node.config.relations[at].label || r.label };
      else node.config.relations.push(r);
    }
    store.ui.suggest = null;
    rerender();
    refreshDrawer();
    toast(`제안을 설정에 넣었습니다.${skipped ? ` 엔티티를 고르지 않은 관계 ${skipped}개는 제외했습니다.` : ""} 한국어 라벨을 채우고 저장하세요.`);
  },
  "ne-connect-next": () => {
    const target = $("#ne-next")?.value;
    if (!target) return toast("다음 단계로 연결할 작업을 먼저 고르세요.", true);
    editable().edges.push({ source: store.ui.nodeId, target });
    rerender();
    refreshDrawer();
  },
  "ne-connect-prev": () => {
    const source = $("#ne-prev")?.value;
    if (!source) return toast("앞 단계로 연결할 작업을 먼저 고르세요.", true);
    const wf = editable();
    if (descendants(wf, store.ui.nodeId).has(source) || wf.edges.some((e) => e.source === source && e.target === store.ui.nodeId)) return toast("순환이 생기거나 이미 있는 연결입니다.", true);
    wf.edges.push({ source, target: store.ui.nodeId });
    rerender();
    refreshDrawer();
    toast(`'${nodeById(source).label}'을(를) 앞 단계로 연결했습니다.`);
  },
};
