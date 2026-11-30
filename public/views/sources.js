import { $, api, badge, button, bytes, closeDialog, confirmDialog, dataTable, date, dialogHead, emptyState, esc, fmt, icon, modal, pageHeading, refreshState, rerender, store, tabs, toast, uploadFile } from "../lib.js";

const CONN_TYPES = {
  http: { label: "HTTP API", icon: "globe", text: "REST/JSON API. 토큰은 별도 파일에 저장" },
  postgres: { label: "PostgreSQL", icon: "database", text: "읽기 전용 계정을 권장합니다" },
  mysql: { label: "MySQL", icon: "database", text: "읽기 전용 계정을 권장합니다" },
};

// ---------- connections ----------

function address(c) {
  return c.type === "http" ? c.url : `${c.host}:${c.port}/${c.database}`;
}

function connectionCard(c) {
  const test = store.ui.connTests?.[c.id];
  const t = CONN_TYPES[c.type];
  return `<article class="surface conn-card"><header><span class="node-icon ${c.type === "http" ? "blue" : "amber"}">${icon(t.icon)}</span><div><h3>${esc(c.name)}</h3><p>${t.label}</p></div>${badge(c.status)}</header><p class="mono address">${esc(address(c))}</p><dl class="facts compact"><div><dt>${c.type === "http" ? "인증" : "사용자"}</dt><dd>${c.type === "http" ? { none: "없음", bearer: "Bearer 토큰", header: `헤더 ${esc(c.headerName)}` }[c.auth] : esc(c.user)}</dd></div><div><dt>비밀 정보</dt><dd>${c.hasSecret ? `<span class="secret-saved">${icon("shield")}저장됨</span>` : c.type === "http" && c.auth === "none" ? "필요 없음" : '<span class="warn-text">없음</span>'}</dd></div><div><dt>마지막 확인</dt><dd>${date(c.checkedAt, "확인 전")}</dd></div></dl>${c.error ? `<p class="run-error">${icon("alert")}${esc(c.error)}</p>` : c.detail ? `<p class="ok-text">${icon("check")}${esc(c.detail)}</p>` : ""}${
    test?.tables?.length ? `<details><summary>확인된 테이블 ${test.tables.length}개</summary><div class="chips">${test.tables.slice(0, 100).map((t) => `<span class="chip mono small">${esc(typeof t === "string" ? t : t.name ?? JSON.stringify(t))}</span>`).join("")}</div></details>` : ""
  }${test?.sample?.length ? `<details open><summary>응답 예시 ${test.sample.length}행</summary>${dataTable(test.sample, null, { limit: 5 })}</details>` : ""}<footer>${button("연결 테스트", "src-conn-test", { class: "small", icon: "play", data: { id: c.id } })}${button("편집", "src-conn-edit", { class: "small", icon: "edit", data: { id: c.id } })}${button("", "src-conn-delete", { class: "small ghost", icon: "trash", label: `${c.name} 삭제`, data: { id: c.id } })}</footer></article>`;
}

function connectionsTab() {
  const list = store.state.connections;
  return `<div class="tab-intro"><p>DB 주소·계정, API 토큰을 한 번 등록하면 여러 원천에서 재사용합니다. 비밀번호와 토큰은 <code>.data/secrets.json</code>에 따로 저장되고 화면·내보내기·로그에는 나타나지 않습니다.</p>${button("새 연결", "src-conn-new", { primary: true, icon: "plus" })}</div>${store.state.capabilities?.allowPrivateNetwork ? "" : `<div class="callout">${icon("info")}<div><p>사내망(사설 IP)의 HTTP API는 기본적으로 막혀 있습니다. 필요하면 서버를 <code>TIDE_ALLOW_PRIVATE_NETWORK=1</code>로 실행하세요.</p></div></div>`}${
    list.length ? `<div class="card-grid">${list.map(connectionCard).join("")}</div>` : emptyState("등록된 연결이 없습니다", "회사 Postgres 읽기 계정이나 토큰이 필요한 API를 등록하세요. 공개 API와 파일은 연결 없이도 쓸 수 있습니다.", button("새 연결", "src-conn-new", { primary: true, icon: "plus" }), "plug")
  }`;
}

function connectionForm(c) {
  const type = c?.type ?? store.ui.connType ?? "http";
  const secretHint = c?.hasSecret ? "저장됨 · 바꿀 때만 새로 입력하세요" : "";
  const typePicker = c
    ? `<p class="hint">유형: <strong>${CONN_TYPES[type].label}</strong> (만든 뒤에는 바꿀 수 없습니다)</p>`
    : `<fieldset class="kind-grid three"><legend class="label">유형</legend>${Object.entries(CONN_TYPES).map(([k, v]) => `<label class="kind-card ${type === k ? "active" : ""}"><input type="radio" name="type" value="${k}" data-conn-type ${type === k ? "checked" : ""}><span class="kind-icon">${icon(v.icon)}</span><strong>${v.label}</strong><small>${v.text}</small></label>`).join("")}</fieldset>`;
  const auth = c?.auth ?? store.ui.connAuth ?? "none";
  const fields =
    type === "http"
      ? `<div class="field"><label for="c-url">기본 주소</label><input id="c-url" name="url" type="url" value="${esc(c?.url)}" placeholder="https://api.example.com" required><p class="hint">토큰을 주소에 넣지 마세요. 아래 인증 설정을 쓰세요.</p></div><div class="grid-2"><div class="field"><label for="c-auth">인증</label><select id="c-auth" name="auth" data-conn-auth><option value="none" ${auth === "none" ? "selected" : ""}>없음</option><option value="bearer" ${auth === "bearer" ? "selected" : ""}>Bearer 토큰</option><option value="header" ${auth === "header" ? "selected" : ""}>사용자 지정 헤더</option></select></div>${auth === "header" ? `<div class="field"><label for="c-header">헤더 이름</label><input id="c-header" name="headerName" value="${esc(c?.headerName)}" placeholder="X-API-Key" required></div>` : "<div></div>"}</div>${auth !== "none" ? `<div class="field"><label for="c-token">토큰</label><input id="c-token" name="token" type="password" autocomplete="new-password" placeholder="${esc(secretHint || "토큰 값")}" ${c?.hasSecret ? "" : "required"}></div>` : ""}`
      : `<div class="grid-2"><div class="field"><label for="c-host">호스트</label><input id="c-host" name="host" value="${esc(c?.host)}" placeholder="db.internal" required></div><div class="field"><label for="c-port">포트</label><input id="c-port" name="port" type="number" min="1" max="65535" value="${esc(c?.port ?? (type === "postgres" ? 5432 : 3306))}" required></div></div><div class="grid-2"><div class="field"><label for="c-db">데이터베이스</label><input id="c-db" name="database" value="${esc(c?.database)}" required></div><div class="field"><label for="c-user">사용자</label><input id="c-user" name="user" value="${esc(c?.user)}" autocomplete="off" required></div></div><div class="grid-2"><div class="field"><label for="c-pass">비밀번호</label><input id="c-pass" name="password" type="password" autocomplete="new-password" placeholder="${esc(secretHint || "비밀번호")}"></div>${type === "postgres" ? `<div class="field"><label for="c-ssl">SSL</label><select id="c-ssl" name="sslmode">${["prefer", "require", "disable"].map((m) => `<option ${(c?.sslmode ?? "prefer") === m ? "selected" : ""}>${m}</option>`).join("")}</select></div>` : "<div></div>"}</div>`;
  modal(
    `${dialogHead(c ? "연결 편집" : "새 연결", "저장한 비밀 정보는 다시 보여 주지 않습니다.")}<form id="conn-form" ${c ? `data-id="${esc(c.id)}"` : ""} data-type="${type}">${typePicker}<div class="field"><label for="c-name">이름</label><input id="c-name" name="name" value="${esc(c?.name)}" maxlength="120" placeholder="예: 회사 주문 DB (읽기 전용)" required></div>${fields}<div class="dialog-footer"><button type="button" class="btn" data-action="close-dialog">취소</button><button class="btn primary" type="submit">${c ? "변경 저장" : "연결 등록"}</button></div></form>`,
  );
}

function httpTestForm(c) {
  modal(
    `${dialogHead(`${esc(c.name)} 테스트`, "기본 주소만 확인하거나, 경로를 넣어 실제 레코드를 읽어 볼 수 있습니다.")}<form id="conn-test-form" data-id="${esc(c.id)}"><div class="field"><label for="t-path">경로 <span class="optional">선택</span></label><input id="t-path" name="path" placeholder="/v1/products" spellcheck="false"></div><div class="field"><label for="t-records">레코드 배열 위치 <span class="optional">선택</span></label><input id="t-records" name="recordsPath" placeholder="data.items" spellcheck="false"></div><div class="dialog-footer"><button type="button" class="btn" data-action="close-dialog">취소</button><button class="btn primary" type="submit">${icon("play")}<span>테스트</span></button></div></form>`,
  );
}

async function testConnection(id, body = {}) {
  toast("연결을 확인하는 중…");
  const result = await api(`/connections/${encodeURIComponent(id)}/test`, { json: body });
  store.ui.connTests = { ...store.ui.connTests, [id]: result };
  await refreshState();
  rerender();
  toast(result.status === "connected" ? `연결 성공: ${result.detail ?? ""}` : `연결 실패: ${result.error ?? "원인을 알 수 없습니다."}`, result.status !== "connected");
}

// ---------- uploads ----------

function uploadsTab() {
  const list = store.state.uploads;
  const users = (id) => store.state.workflows.filter((w) => w.nodes.some((n) => n.config?.uploadId === id)).map((w) => w.name);
  return `<div class="tab-intro"><p>업로드한 파일은 워크플로의 '파일 업로드' 또는 'SQLite 파일' 원천에서 고를 수 있습니다. 원본 파일은 로컬 작업 폴더에만 저장됩니다.</p></div><label class="dropzone large" data-src-drop>${icon("upload")}<strong>파일을 끌어 놓거나 눌러서 선택</strong><span>CSV · JSON · JSONL · Parquet · SQLite(.db) · 최대 50MB</span><input type="file" class="sr-only" id="src-upload" accept=".csv,.json,.jsonl,.ndjson,.parquet,.db,.sqlite,.sqlite3"></label><p class="upload-status" id="src-upload-status" role="status" aria-live="polite"></p>${
    list.length
      ? `<div class="table-scroll"><table class="list-table"><thead><tr><th scope="col">파일</th><th scope="col">형식</th><th scope="col">크기</th><th scope="col">올린 시각</th><th scope="col">사용 중인 워크플로</th><th scope="col"><span class="sr-only">관리</span></th></tr></thead><tbody>${list
          .map((u) => {
            const used = users(u.id);
            return `<tr><td><strong>${esc(u.name)}</strong><small class="mono block">${esc(u.id)}</small></td><td>${esc(u.format.toUpperCase())}</td><td>${bytes(u.size)}</td><td>${date(u.createdAt)}</td><td>${used.length ? used.map(esc).join(", ") : '<span class="muted">없음</span>'}</td><td>${button("", "src-upload-delete", { class: "small ghost", icon: "trash", label: `${u.name} 삭제`, data: { id: u.id }, disabled: used.length > 0 })}</td></tr>`;
          })
          .join("")}</tbody></table></div>`
      : '<p class="empty-inline">아직 올린 파일이 없습니다.</p>'
  }`;
}

async function doUpload(file) {
  const status = $("#src-upload-status");
  if (status) status.textContent = `${file.name} 업로드 중…`;
  try {
    const u = await uploadFile(file);
    rerender();
    toast(`${u.name}을(를) 올렸습니다. 워크플로의 원천에서 선택하세요.`);
  } catch (error) {
    if (status) status.textContent = error.message;
    toast(error.message, true);
  }
}

// ---------- crawlers ----------

const CONTRACT = `<div class="contract"><h4>${icon("info")} 크롤러 실행 규칙</h4><ul><li><b>입력</b> 노드 설정의 파라미터가 환경 변수 <code>TIDE_PARAMS</code>(JSON 문자열)로 들어옵니다.</li><li><b>출력</b> 표준 출력에 JSON 배열 또는 JSON Lines를 쓰거나, <code>TIDE_OUTPUT_DIR</code> 폴더에 <code>output.csv</code> · <code>output.json</code> · <code>output.jsonl</code> · <code>output.parquet</code> 중 하나를 씁니다.</li><li><b>로그</b> 진행 메시지는 표준 오류(stderr)에 쓰면 실행 로그에 남습니다.</li><li><b>격리</b> 임시 폴더에서 시간 제한(기본 300초)과 함께 실행되며, Tide의 비밀 정보는 전달되지 않습니다. 신뢰할 수 있는 코드만 등록하세요.</li></ul></div>`;

function crawlerEditor() {
  const { state, ui } = store;
  const isNew = ui.crawlerId === "new";
  const c = isNew ? null : state.crawlers.find((x) => x.id === ui.crawlerId);
  const draft = ui.crawlerDraft?.id === (c?.id ?? "new") ? ui.crawlerDraft : null;
  const code = draft?.code ?? c?.code ?? "import json, os\n\nparams = json.loads(os.environ.get(\"TIDE_PARAMS\", \"{}\"))\nrows = [{\"id\": 1, \"name\": \"example\"}]\nprint(json.dumps(rows, ensure_ascii=False))\n";
  const changed = draft && c && (draft.code !== c.code || draft.name !== c.name || draft.description !== (c.description ?? ""));
  const test = ui.crawlerTest?.id === (c?.id ?? "new") ? ui.crawlerTest : null;
  const python = state.capabilities?.python;
  return `<form id="crawler-form" class="surface crawler-editor" data-id="${esc(c?.id ?? "")}"><div class="section-toolbar"><div><h2>${isNew ? "새 크롤러" : esc(c.name)}</h2><p>${isNew ? "저장하면 버전 1로 등록됩니다." : `현재 버전 v${c.version} · ${date(c.updatedAt)} 저장`}${changed ? ' · <span class="warn-text">저장 전 변경 있음</span>' : ""}</p></div><div class="row-actions">${c ? button("", "src-crawler-delete", { class: "ghost", icon: "trash", label: "크롤러 삭제", data: { id: c.id } }) : ""}<button class="btn primary" type="submit">${icon("save")}<span>${isNew ? "등록" : "저장 (코드가 바뀌면 새 버전)"}</span></button></div></div><div class="grid-2"><div class="field"><label for="k-name">이름</label><input id="k-name" name="name" data-crawler="name" value="${esc(draft?.name ?? c?.name ?? "")}" maxlength="120" required></div><div class="field"><label for="k-desc">설명 <span class="optional">선택</span></label><input id="k-desc" name="description" data-crawler="description" value="${esc(draft?.description ?? c?.description ?? "")}" maxlength="500"></div></div><div class="field"><div class="label-row"><label for="k-code">Python 코드</label>${
    c?.versions?.length > 1 ? `<span class="inline-field"><label for="k-version">버전 불러오기</label><select id="k-version">${c.versions.map((v) => `<option value="${v.version}" ${v.version === c.version ? "selected" : ""}>v${v.version} · ${date(v.savedAt)}</option>`).join("")}</select></span>` : ""
  }</div><textarea id="k-code" name="code" class="code" rows="18" spellcheck="false" data-crawler="code">${esc(code)}</textarea><p class="hint">Tab 키는 공백 4칸을 넣습니다. Shift+Tab으로 다음 칸으로 이동합니다.</p></div>${CONTRACT}<fieldset class="subsection test-run"><legend>테스트 실행 <small class="hint">저장하지 않은 현재 코드로 실행합니다 · 결과는 적재하지 않습니다</small></legend>${python ? "" : `<div class="callout warn">${icon("alert")}<div><strong>이 환경에는 Python이 없어 크롤러를 실행할 수 없습니다</strong><p>Docker 이미지(python3, requests, beautifulsoup4 포함)로 실행하거나 python3를 설치하세요.</p></div></div>`}<div class="grid-2"><div class="field"><label for="k-params">파라미터 (JSON)</label><textarea id="k-params" class="code" rows="3" spellcheck="false">${esc(ui.crawlerParams ?? "{}")}</textarea></div><div class="field"><label for="k-timeout">시간 제한(초)</label><input id="k-timeout" type="number" min="1" max="3600" value="${esc(ui.crawlerTimeout ?? 60)}"></div></div>${button(test?.loading ? "실행 중…" : "테스트 실행", "src-crawler-test", { icon: "play", disabled: !python || test?.loading || isNew })}${isNew ? '<p class="hint">먼저 등록하면 테스트할 수 있습니다.</p>' : ""}${
    test && !test.loading
      ? `<div class="test-result" role="status">${test.error && !test.status ? `<div class="callout error">${icon("alert")}<div><p>${esc(test.error)}</p></div></div>` : `<div class="run-summary">${badge(test.status)}${test.status === "succeeded" ? `<span>${test.rowCount == null ? "파일 출력" : `${fmt(test.rowCount)}행`}</span>` : `<span>${esc({ timeout: "시간 초과", exit: "비정상 종료", output: "출력 형식 오류" }[test.kind] ?? test.kind ?? "")}</span>`}<span>${test.durationMs != null ? `${fmt(test.durationMs)} ms` : ""}</span></div>${test.error ? `<p class="run-error">${icon("alert")}${esc(test.error)}</p>` : ""}${test.sample?.length ? `<h4>출력 예시</h4>${dataTable(test.sample, null, { limit: 20 })}` : ""}${test.logs?.length ? `<h4>로그 (stderr)</h4><pre class="log-block">${esc(test.logs.join("\n"))}</pre>` : ""}`}</div>`
      : ""
  }</fieldset></form>`;
}

function crawlersTab() {
  const { state, ui } = store;
  if (!ui.crawlerId || (ui.crawlerId !== "new" && !state.crawlers.some((c) => c.id === ui.crawlerId))) ui.crawlerId = state.crawlers[0]?.id ?? "new";
  return `<div class="split"><nav class="catalog" aria-label="크롤러 목록">${button("새 크롤러", "src-crawler-new", { icon: "plus", class: "block-btn" })}<ul>${state.crawlers
    .map((c) => `<li><button type="button" class="catalog-item ${c.id === ui.crawlerId ? "active" : ""}" data-action="src-crawler-open" data-id="${esc(c.id)}" ${c.id === ui.crawlerId ? 'aria-current="true"' : ""}><span>${esc(c.name)}</span><small>v${c.version} · ${date(c.updatedAt)}</small></button></li>`)
    .join("")}${ui.crawlerId === "new" ? '<li><span class="catalog-item active">새 크롤러 (저장 전)</span></li>' : ""}</ul></nav>${crawlerEditor()}</div>`;
}

function render() {
  const tab = store.ui.sourcesTab ?? "connections";
  return `${pageHeading("CONNECT", "원천 관리", "데이터를 가져올 곳을 한곳에서 관리합니다. 연결 · 업로드한 파일 · Python 크롤러를 워크플로의 원천 작업에서 재사용합니다.")}${tabs("sources", [["connections", `연결 <span class="count">${store.state.connections.length}</span>`, "plug"], ["uploads", `업로드 파일 <span class="count">${store.state.uploads.length}</span>`, "file"], ["crawlers", `크롤러 <span class="count">${store.state.crawlers.length}</span>`, "bug"]], tab)}<div role="tabpanel">${tab === "uploads" ? uploadsTab() : tab === "crawlers" ? crawlersTab() : connectionsTab()}</div>`;
}

const crawlerDraft = () => {
  const c = store.state.crawlers.find((x) => x.id === store.ui.crawlerId);
  if (store.ui.crawlerDraft?.id !== (c?.id ?? "new")) store.ui.crawlerDraft = { id: c?.id ?? "new", name: c?.name ?? "", description: c?.description ?? "", code: c?.code ?? $("#k-code")?.value ?? "" };
  return store.ui.crawlerDraft;
};

function parseParams() {
  const text = $("#k-params").value.trim() || "{}";
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`파라미터 JSON 오류: ${error.message}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("파라미터는 JSON 객체({ … })로 입력하세요.");
  return value;
}

export default {
  render,
  actions: {
    "src-conn-new": () => {
      store.ui.connType = "http";
      store.ui.connAuth = "none";
      connectionForm(null);
    },
    "src-conn-edit": (el) => {
      store.ui.connAuth = null;
      connectionForm(store.state.connections.find((c) => c.id === el.dataset.id));
    },
    "src-conn-test": async (el) => {
      const c = store.state.connections.find((x) => x.id === el.dataset.id);
      if (c.type === "http") return httpTestForm(c);
      el.disabled = true;
      try {
        await testConnection(c.id);
      } finally {
        el.disabled = false;
      }
    },
    "src-conn-delete": async (el) => {
      const c = store.state.connections.find((x) => x.id === el.dataset.id);
      if (!(await confirmDialog("연결 삭제", `'${esc(c.name)}' 연결과 저장된 비밀 정보를 지웁니다. 이 연결을 쓰는 워크플로가 있으면 삭제할 수 없습니다.`, "삭제"))) return;
      await api(`/connections/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      await refreshState();
      rerender();
      toast("연결을 삭제했습니다.");
    },
    "src-upload-delete": async (el) => {
      const u = store.state.uploads.find((x) => x.id === el.dataset.id);
      if (!(await confirmDialog("파일 삭제", `'${esc(u.name)}' 파일을 지웁니다. 이미 적재된 raw 테이블은 남습니다.`, "삭제"))) return;
      await api(`/uploads/${encodeURIComponent(u.id)}`, { method: "DELETE" });
      await refreshState();
      rerender();
      toast("파일을 삭제했습니다.");
    },
    "src-crawler-open": (el) => {
      store.ui.crawlerId = el.dataset.id;
      store.ui.crawlerDraft = null;
      rerender();
    },
    "src-crawler-new": () => {
      store.ui.crawlerId = "new";
      store.ui.crawlerDraft = null;
      rerender();
      $("#k-name")?.focus();
    },
    "src-crawler-delete": async (el) => {
      const c = store.state.crawlers.find((x) => x.id === el.dataset.id);
      if (!(await confirmDialog("크롤러 삭제", `'${esc(c.name)}'와 모든 버전을 지웁니다. 이 크롤러를 쓰는 워크플로가 있으면 삭제할 수 없습니다.`, "삭제"))) return;
      await api(`/crawlers/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      store.ui.crawlerId = null;
      store.ui.crawlerDraft = null;
      await refreshState();
      rerender();
      toast("크롤러를 삭제했습니다.");
    },
    "src-crawler-test": async () => {
      const id = store.ui.crawlerId;
      const params = parseParams();
      store.ui.crawlerParams = $("#k-params").value;
      store.ui.crawlerTimeout = Number($("#k-timeout").value) || 60;
      const code = $("#k-code").value;
      crawlerDraft().code = code;
      store.ui.crawlerTest = { id, loading: true };
      rerender();
      try {
        const result = await api(`/crawlers/${encodeURIComponent(id)}/test-run`, { json: { code, params, timeoutSeconds: store.ui.crawlerTimeout } });
        store.ui.crawlerTest = { id, ...result };
      } catch (error) {
        store.ui.crawlerTest = { id, error: error.message };
      }
      rerender();
    },
  },
  submit: {
    "conn-form": async (form, values) => {
      const id = form.dataset.id;
      const type = form.dataset.type;
      const body = { name: values.name };
      if (type === "http") {
        Object.assign(body, { url: values.url, auth: values.auth, headerName: values.headerName ?? "" });
        if (values.token) body.secret = { token: values.token };
      } else {
        Object.assign(body, { host: values.host, port: Number(values.port), database: values.database, user: values.user });
        if (values.sslmode) body.sslmode = values.sslmode;
        if (values.password) body.secret = { password: values.password };
      }
      if (!id) body.type = type;
      const saved = await api(id ? `/connections/${encodeURIComponent(id)}` : "/connections", { method: id ? "PUT" : "POST", json: body });
      await refreshState();
      closeDialog();
      store.ui.sourcesTab = "connections";
      rerender();
      toast(`'${saved.name}' 연결을 저장했습니다. 연결 테스트로 실제 접속을 확인하세요.`);
    },
    "conn-test-form": async (form, values) => {
      closeDialog();
      await testConnection(form.dataset.id, values.path ? { path: values.path, recordsPath: values.recordsPath || undefined } : {});
    },
    "crawler-form": async (form, values) => {
      const id = form.dataset.id;
      const body = { name: values.name, description: values.description, code: values.code };
      const before = store.state.crawlers.find((c) => c.id === id)?.version;
      const saved = await api(id ? `/crawlers/${encodeURIComponent(id)}` : "/crawlers", { method: id ? "PUT" : "POST", json: body });
      store.ui.crawlerId = saved.id;
      store.ui.crawlerDraft = null;
      await refreshState();
      rerender();
      toast(!id ? `크롤러를 v${saved.version}로 등록했습니다.` : saved.version !== before ? `코드가 바뀌어 v${saved.version}로 저장했습니다.` : "이름과 설명을 저장했습니다. (코드 변경 없음)");
    },
  },
  async change(e) {
    const el = e.target;
    if (el.matches("[data-conn-type]")) {
      store.ui.connType = el.value;
      store.ui.connAuth = "none";
      connectionForm(null);
      return true;
    }
    if (el.matches("[data-conn-auth]")) {
      const form = el.form;
      const editing = store.state.connections.find((c) => c.id === form.dataset.id);
      const name = form.elements.name.value;
      const url = form.elements.url.value;
      store.ui.connAuth = el.value;
      connectionForm(editing ? { ...editing, auth: el.value } : null);
      $("#c-name").value = name;
      $("#c-url").value = url;
      $("#c-auth").focus();
      return true;
    }
    if (el.id === "src-upload" && el.files[0]) {
      await doUpload(el.files[0]);
      return true;
    }
    if (el.id === "k-version") {
      const c = store.state.crawlers.find((x) => x.id === store.ui.crawlerId);
      const v = await api(`/crawlers/${encodeURIComponent(c.id)}/versions/${el.value}`);
      const draft = crawlerDraft();
      draft.code = v.code;
      rerender();
      toast(`v${v.version} 코드를 편집기에 불러왔습니다. 저장하면 새 버전이 됩니다.`);
      return true;
    }
    return false;
  },
  input(e) {
    const el = e.target;
    if (el.dataset.crawler) {
      crawlerDraft()[el.dataset.crawler] = el.value;
      return true;
    }
    return false;
  },
  drop(e) {
    const zone = e.target.closest?.("[data-src-drop]");
    if (!zone) return false;
    e.preventDefault();
    zone.classList.toggle("over", e.type === "dragover");
    if (e.type === "drop" && e.dataTransfer.files[0]) doUpload(e.dataTransfer.files[0]);
    return true;
  },
};
