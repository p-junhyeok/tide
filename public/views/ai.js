import { $, api, button, copyText, dataTable, date, esc, icon, layerTag, pageHeading, refreshState, rerender, store, toast } from "../lib.js";

const EXAMPLES = ["평균 가격은 얼마야?", "김민수가 주문한 상품은?", "상품 데이터는 어디서 왔어?", "가장 많이 오른 상품은?", "총 매출은?"];
const PROVIDERS = {
  none: { label: "사용 안 함 (규칙 모드)", text: "LLM 없이 그래프 검색·리니지·컬럼 동의어 규칙으로 답합니다. 비용이 들지 않고 결과가 항상 같습니다." },
  anthropic: { label: "Anthropic (Claude)", text: "Claude가 Tide 도구를 직접 호출해 데이터를 탐색하고 답합니다. API 키가 필요합니다." },
  openai: { label: "OpenAI 호환 API", text: "OpenAI 또는 호환 서버(vLLM, LM Studio 등). 모델 이름과 API 키가 필요합니다." },
  ollama: { label: "Ollama (로컬 모델)", text: "내 컴퓨터의 Ollama 서버를 씁니다. 도구 호출을 지원하는 모델 이름이 필요합니다." },
};
const MODEL_PLACEHOLDER = { anthropic: "claude-opus-5-5 (비우면 기본값)", openai: "모델 이름 (필수)", ollama: "모델 이름 (필수), 예: ollama list에 보이는 이름" };
const BASE_PLACEHOLDER = { openai: "https://api.openai.com/v1", ollama: "http://127.0.0.1:11434" };
const TOOLS = [
  ["graph_overview", "엔티티·관계 종류와 개수 요약"],
  ["search_entities", "이름·키워드로 엔티티 검색"],
  ["get_entity", "엔티티의 속성과 이웃"],
  ["lineage", "데이터셋·엔티티의 출처 경로"],
  ["list_datasets", "웨어하우스 테이블과 컬럼 설명"],
  ["query_sql", "읽기 전용 SELECT (최대 200행)"],
  ["ask", "Tide 챗봇과 같은 종합 답변"],
];

// Example questions the user has not asked yet, offered after an answer the data could not cover.
function followUps() {
  const asked = new Set((store.ui.chat ?? []).filter((m) => m.role === "user").map((m) => m.content));
  return EXAMPLES.filter((q) => !asked.has(q)).slice(0, 3);
}

const modeLabel = (mode) => (mode === "rules" ? "규칙 모드" : mode?.startsWith("llm:") ? `LLM: ${mode.slice(4)}` : mode || "알 수 없음");

function message(m, i) {
  if (m.role === "user") return `<li class="msg user"><span class="avatar" aria-hidden="true">나</span><div class="bubble">${esc(m.content)}</div></li>`;
  if (m.error) return `<li class="msg assistant"><span class="avatar" aria-hidden="true">${icon("sparkle")}</span><div class="bubble error" role="alert">${icon("alert")}${esc(m.error)}</div></li>`;
  const r = m.result;
  return `<li class="msg assistant"><span class="avatar" aria-hidden="true">${icon("sparkle")}</span><div class="answer"><div class="answer-meta"><span class="mode-badge ${r.mode === "rules" ? "rules" : "llm"}">${icon(r.mode === "rules" ? "settings" : "sparkle")}${esc(modeLabel(r.mode))}</span>${r.durationMs != null ? `<span>${r.durationMs < 1000 ? `${r.durationMs} ms` : `${(r.durationMs / 1000).toFixed(1)} s`}</span>` : ""}${r.unanswered ? '<span class="warn-text">데이터로 답하지 못함</span>' : ""}</div>${r.notice ? `<p class="callout warn small">${icon("info")}${esc(r.notice)}</p>` : ""}<div class="bubble">${esc(r.answer).replace(/\n/g, "<br>")}</div>${
    r.entities?.length ? `<div class="answer-block"><h4>근거 엔티티</h4><div class="chips">${r.entities.map((e) => `<button type="button" class="chip" data-action="gr-entity" data-id="${esc(e.id)}">${icon("graph")}${esc(e.title)} <small class="mono">${esc(e.entity)}</small></button>`).join("")}</div></div>` : ""
  }${
    r.rows?.length ? `<details class="answer-block"><summary>계산에 쓴 결과 ${r.rows.length}행</summary>${dataTable(r.rows, null, { limit: 20, caption: "답변 근거 행" })}</details>` : ""
  }${r.sql ? `<details class="answer-block"><summary>실행한 SQL</summary><pre class="log-block">${esc(r.sql)}</pre></details>` : ""}${
    r.lineage ? `<div class="answer-block"><h4>${icon("branch")} 출처 경로</h4>${(r.lineage.paths?.length ? r.lineage.paths.map((p) => p.join(" → ")) : String(r.lineage.summary ?? "").split("\n")).map((l) => `<p class="mono small-text">${esc(l)}</p>`).join("")}<button type="button" class="link" data-action="gr-lineage-of" data-target="${esc(String(r.lineage.target ?? "").replace(/^entity:/, ""))}">리니지 그래프에서 보기</button></div>` : ""
  }${
    r.toolCalls?.length ? `<details class="answer-block"><summary>LLM이 호출한 도구 ${r.toolCalls.length}개</summary><ol class="tool-calls">${r.toolCalls.map((t) => `<li><code>${esc(t.name ?? t.tool ?? "")}</code>${t.input ? ` <span class="mono hint">${esc(JSON.stringify(t.input)).slice(0, 160)}</span>` : ""}${t.error ? ` <span class="error-text">${esc(t.error)}</span>` : ""}</li>`).join("")}</ol></details>` : ""
  }<div class="answer-block sources"><h4>출처</h4>${
    r.sources?.length
      ? `<ul>${r.sources.map((s) => `<li>${layerTag(s.layer)}<button type="button" class="link mono" data-action="ds-open" data-id="${esc(s.datasetId)}">${esc(s.datasetId)}</button><span class="hint">갱신 ${date(s.updatedAt)}</span>${s.runId ? `<button type="button" class="link mono hint" data-action="run-detail" data-id="${esc(s.runId)}">실행 ${esc(s.runId.slice(4, 12))}</button>` : ""}</li>`).join("")}</ul>`
      : '<p class="hint">사용한 데이터셋이 없습니다.</p>'
  }</div>${i === store.ui.chat.length - 1 && r.unanswered ? `<div class="answer-block follow-ups"><p class="hint">${icon("info")}질문을 바꾸거나, 모델 컬럼에 동의어를 추가하면 규칙 모드가 더 많은 질문에 답할 수 있습니다. 이렇게 물어보세요:</p><div class="chips">${followUps().map((q) => `<button type="button" class="chip" data-action="ai-example" data-q="${esc(q)}" ${store.ui.asking ? "disabled" : ""}>${icon("chat")}${esc(q)}</button>`).join("")}</div></div>` : ""}</div></li>`;
}

function chatPanel() {
  const { ui, state } = store;
  const chat = ui.chat ?? [];
  const llm = state.capabilities?.llm ?? {};
  const hasData = state.datasets.length > 0;
  return `<section class="surface chat" aria-labelledby="chat-title"><header class="chat-head"><div><h2 id="chat-title">데이터에게 질문하기</h2><p>답변마다 사용한 모드, 근거 엔티티, 출처 데이터셋과 실행 ID가 붙습니다.</p></div><span class="mode-badge ${llm.ready ? "llm" : "rules"}">${llm.ready ? `${icon("sparkle")}LLM: ${esc(llm.provider)} · ${esc(llm.model)}` : `${icon("settings")}규칙 모드`}</span></header>${hasData ? "" : `<div class="callout">${icon("info")}<div><strong>아직 데이터가 없습니다</strong><p>워크플로를 먼저 실행해야 답할 수 있습니다.</p>${button("샘플 실행", "gr-run-sample", { class: "small", icon: "play" })}</div></div>`}<ol class="messages" aria-live="polite">${
    chat.length ? chat.map(message).join("") : `<li class="chat-welcome">${icon("sparkle")}<p>예시 질문을 눌러 시작해 보세요.</p></li>`
  }${ui.asking ? `<li class="msg assistant pending"><span class="avatar" aria-hidden="true">${icon("sparkle")}</span><div class="bubble"><span class="pulse"></span>${llm.ready ? "LLM이 도구로 데이터를 탐색하는 중…" : "그래프와 마트를 조회하는 중…"}</div></li>` : ""}</ol><div class="chips examples" aria-label="예시 질문">${EXAMPLES.map((q) => `<button type="button" class="chip" data-action="ai-example" data-q="${esc(q)}" ${ui.asking ? "disabled" : ""}>${esc(q)}</button>`).join("")}</div><form id="chat-form" class="chat-input"><label for="chat-q" class="sr-only">질문</label><input id="chat-q" name="question" placeholder="예: 전자기기 카테고리 상품의 평균 가격은?" autocomplete="off" maxlength="1000" required ${ui.asking ? "disabled" : ""}><button class="btn primary" type="submit" ${ui.asking ? "disabled" : ""} aria-label="질문 보내기">${icon("arrow")}<span>보내기</span></button></form>${chat.length ? `<button type="button" class="link small-text" data-action="ai-clear">대화 지우기</button>` : ""}</section>`;
}

function settingsPanel() {
  const llm = store.state.capabilities?.llm ?? {};
  const provider = store.ui.llmProvider ?? llm.provider ?? "none";
  const saved = provider === llm.provider;
  const keyed = provider === "anthropic" || provider === "openai";
  return `<section class="surface side-panel" aria-labelledby="llm-title"><h2 id="llm-title">${icon("settings")} LLM 설정</h2><p class="status-line ${llm.ready ? "ok" : ""}">${llm.ready ? `${icon("check")}준비됨 · ${esc(llm.provider)} · ${esc(llm.model)}` : `${icon("info")}${esc(llm.missing ?? "LLM이 설정되지 않았습니다.")} 지금은 규칙 모드로 답합니다.`}</p>${llm.envOverride ? `<p class="callout warn small">${icon("alert")}서버 환경 변수(TIDE_LLM_PROVIDER/MODEL)가 이 설정보다 우선합니다.</p>` : ""}<form id="llm-form"><div class="field"><label for="llm-provider">제공자</label><select id="llm-provider" name="provider">${Object.entries(PROVIDERS).map(([k, v]) => `<option value="${k}" ${k === provider ? "selected" : ""}>${v.label}</option>`).join("")}</select><p class="hint">${PROVIDERS[provider].text}</p></div>${
    provider !== "none"
      ? `<div class="field"><label for="llm-model">모델</label><input id="llm-model" name="model" value="${esc(saved ? (llm.model === "claude-opus-5-5" && provider === "anthropic" ? "" : llm.model) : "")}" placeholder="${esc(MODEL_PLACEHOLDER[provider])}" spellcheck="false" ${provider === "anthropic" ? "" : "required"}></div>${provider === "anthropic" ? "" : `<div class="field"><label for="llm-base">기본 주소 <span class="optional">선택</span></label><input id="llm-base" name="baseUrl" value="${esc(saved ? llm.baseUrl : "")}" placeholder="${esc(BASE_PLACEHOLDER[provider])}" spellcheck="false"></div>`}${
          keyed ? `<div class="field"><label for="llm-key">API 키</label><input id="llm-key" name="apiKey" type="password" autocomplete="off" placeholder="${llm.hasApiKey?.[provider] ? "저장됨 · 바꿀 때만 입력" : "sk-…"}"><p class="hint">키는 secrets.json에만 저장되고 화면에 다시 보이지 않습니다.${llm.hasApiKey?.[provider] ? " 환경 변수로 준 키도 여기서 '저장됨'으로 표시됩니다." : ""}</p></div>` : ""
        }`
      : ""
  }<button class="btn primary" type="submit">${icon("save")}<span>설정 저장</span></button></form></section>`;
}

function mcpPanel() {
  const origin = location.origin;
  const cli = `claude mcp add --transport http tide ${origin}/mcp`;
  const desktop = JSON.stringify({ mcpServers: { tide: { command: "node", args: ["<Tide 폴더 경로>/bin/tide-mcp.mjs"], env: { TIDE_URL: origin } } } }, null, 2);
  return `<section class="surface side-panel" aria-labelledby="mcp-title"><h2 id="mcp-title">${icon("plug")} Claude에 연결 (MCP)</h2><p class="hint">Claude Code나 Claude Desktop이 이 Tide의 그래프·리니지·SQL 도구를 직접 쓰게 합니다. AI 스튜디오와 같은 데이터, 같은 답을 받습니다.</p><h3>Claude Code</h3><div class="code-copy"><pre class="log-block">${esc(cli)}</pre>${button("", "ai-copy", { class: "small ghost", icon: "copy", label: "Claude Code 명령 복사", data: { text: cli } })}</div><h3>Claude Desktop <small class="hint">claude_desktop_config.json</small></h3><div class="code-copy"><pre class="log-block">${esc(desktop)}</pre>${button("", "ai-copy", { class: "small ghost", icon: "copy", label: "Claude Desktop 설정 복사", data: { text: desktop } })}</div><p class="hint">&lt;Tide 폴더 경로&gt;를 이 저장소의 실제 경로로 바꾸세요. Tide 서버가 켜져 있어야 합니다.</p><h3>제공하는 도구</h3><ul class="tool-list">${TOOLS.map(([n, d]) => `<li><code>${n}</code><span>${d}</span></li>`).join("")}</ul></section>`;
}

function render() {
  return `${pageHeading("ASK YOUR DATA", "AI 스튜디오", "지식 그래프와 마트를 근거로 답합니다. 모든 답에 출처가 붙고, 데이터에 없는 내용은 지어내지 않습니다.")}<div class="ai-layout">${chatPanel()}<div class="ai-side">${settingsPanel()}${mcpPanel()}</div></div>`;
}

async function ask(question) {
  const { ui } = store;
  if (ui.asking || !question.trim()) return;
  ui.chat ??= [];
  const history = ui.chat.slice(-10).map((m) => ({ role: m.role, content: m.role === "user" ? m.content : m.result?.answer ?? m.error ?? "" })).filter((m) => m.content);
  ui.chat.push({ role: "user", content: question.trim() });
  ui.asking = true;
  ui.chatScroll = true;
  rerender();
  try {
    ui.chat.push({ role: "assistant", result: await api("/chat", { json: { question: question.trim(), history } }) });
  } catch (error) {
    ui.chat.push({ role: "assistant", error: error.message });
  } finally {
    ui.asking = false;
    ui.chatScroll = true;
    rerender();
    $("#chat-q")?.focus();
  }
}

export default {
  render,
  mount() {
    if (store.ui.chatScroll) {
      store.ui.chatScroll = false;
      [...document.querySelectorAll(".messages > .msg.user")].at(-1)?.scrollIntoView({ block: "start" });
    }
  },
  actions: {
    "ai-example": (el) => ask(el.dataset.q),
    "ai-clear": () => {
      store.ui.chat = [];
      rerender();
    },
    "ai-copy": (el) => copyText(el.dataset.text),
  },
  submit: {
    "chat-form": (form, values) => {
      form.reset();
      return ask(values.question);
    },
    "llm-form": async (form, values) => {
      const body = { provider: values.provider, model: values.model ?? "", baseUrl: values.baseUrl ?? "" };
      if (values.apiKey) body.apiKey = values.apiKey;
      const llm = await api("/settings/llm", { method: "PUT", json: body });
      await refreshState();
      store.ui.llmProvider = null;
      rerender();
      toast(llm.ready ? `LLM 설정 완료: ${llm.provider} · ${llm.model}` : `설정을 저장했습니다. ${llm.missing ?? ""}`, !llm.ready && llm.provider !== "none");
    },
  },
  change(e) {
    if (e.target.id === "llm-provider") {
      store.ui.llmProvider = e.target.value;
      rerender();
      $("#llm-provider")?.focus();
      return true;
    }
    return false;
  },
};
