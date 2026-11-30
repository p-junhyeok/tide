import Anthropic from "@anthropic-ai/sdk";
import { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
import { TOOL_DEFS } from "./tools.mjs";

export const PROVIDERS = ["none", "anthropic", "openai", "ollama"];
export const DEFAULT_MODELS = { anthropic: "claude-opus-5-5" };
const MAX_TOOL_ROUNDS = 8;
const RESULT_LIMIT = 40000;

export const SYSTEM_PROMPT = `당신은 Tide 데이터 플랫폼의 데이터 비서입니다. 사용자의 질문에 Tide 웨어하우스와 지식 그래프의 실제 데이터만으로 답합니다.

- 먼저 graph_overview 또는 list_datasets로 어떤 데이터가 있는지 확인하고, search_entities·get_entity로 그래프를 탐색하고, 집계가 필요하면 query_sql을 쓰세요.
- 도구 결과에 없는 사실은 만들지 말고, 데이터로 답할 수 없으면 무엇이 부족한지 말하세요.
- "어디서 왔는지" 같은 출처 질문에는 lineage 도구를 쓰세요.
- 답은 한국어로 간결하게 쓰고, 근거가 된 엔티티나 데이터셋 이름을 함께 밝히세요.`;

export function resolveLlmConfig(settings = {}, secrets = {}, env = process.env) {
  const provider = env.TIDE_LLM_PROVIDER || settings.provider || "none";
  if (!PROVIDERS.includes(provider)) throw new Error(`지원하지 않는 LLM 제공자입니다: ${provider}`);
  const model = env.TIDE_LLM_MODEL || settings.model || DEFAULT_MODELS[provider] || "";
  const apiKey =
    provider === "anthropic" ? env.ANTHROPIC_API_KEY || secrets.anthropicApiKey :
    provider === "openai" ? env.OPENAI_API_KEY || secrets.openaiApiKey : undefined;
  const baseUrl =
    env.TIDE_LLM_BASE_URL || settings.baseUrl ||
    (provider === "openai" ? "https://api.openai.com/v1" : provider === "ollama" ? "http://127.0.0.1:11434" : "");
  const missing =
    provider === "none" ? "LLM이 설정되지 않았습니다." :
    !model ? "모델 이름을 입력하세요." :
    provider === "anthropic" && !apiKey ? "API 키가 필요합니다." :
    provider === "openai" && !apiKey && baseUrl === "https://api.openai.com/v1" ? "API 키가 필요합니다. (키가 필요 없는 호환 게이트웨이는 기본 주소를 바꾸세요)" : null;
  return { provider, model, apiKey, baseUrl, ready: !missing, missing };
}

const clip = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > RESULT_LIMIT ? `${text.slice(0, RESULT_LIMIT)}…(결과가 길어 잘랐습니다)` : text;
};

// runTool(name, input) -> result object; throws on tool error.
async function askAnthropic(config, messages, runTool, { fetch } = {}) {
  const client = new Anthropic({ apiKey: config.apiKey, ...(fetch ? { fetch } : {}) });
  const tools = TOOL_DEFS.map((def) =>
    betaTool({
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema,
      run: async (input) => {
        try {
          return clip(await runTool(def.name, input));
        } catch (error) {
          return `오류: ${error.message}`;
        }
      },
    }),
  );
  const final = await client.beta.messages.toolRunner({
    model: config.model,
    max_tokens: 16000,
    system: SYSTEM_PROMPT,
    output_config: { effort: "medium" },
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thread: false,
    max_iterations: MAX_TOOL_ROUNDS,
    tools,
    messages,
  });
  if (final.stop_reason === "refusal")
    throw new Error(`모델이 답변을 거절했습니다.${final.stop_details?.category ? ` (${final.stop_details.category})` : ""}`);
  const text = final.content.filter((block) => block.type === "text").map((block) => block.text).join("\n").trim();
  if (!text) throw new Error(final.stop_reason === "max_tokens" ? "답변이 너무 길어 중간에 끊겼습니다." : `도구 호출 ${MAX_TOOL_ROUNDS}회 안에 답을 완성하지 못했습니다. 질문을 나눠서 해 보세요.`);
  return text;
}

function finalText(content) {
  const text = String(content ?? "").trim();
  if (!text) throw new Error("LLM이 빈 답변을 반환했습니다.");
  return text;
}

async function postJson(url, body, headers, fetchImpl = fetch) {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(300000),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`LLM 요청 실패 (HTTP ${response.status}): ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

const openAiTools = () =>
  TOOL_DEFS.map((def) => ({ type: "function", function: { name: def.name, description: def.description, parameters: def.inputSchema } }));

// OpenAI-compatible chat completions (also works with compatible gateways via baseUrl).
async function askOpenAi(config, messages, runTool, { fetch: fetchImpl } = {}) {
  const history = [{ role: "system", content: SYSTEM_PROMPT }, ...messages];
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const data = await postJson(
      `${config.baseUrl.replace(/\/$/, "")}/chat/completions`,
      { model: config.model, messages: history, tools: openAiTools() },
      config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {},
      fetchImpl,
    );
    const message = data.choices?.[0]?.message;
    if (!message) throw new Error("LLM 응답에 메시지가 없습니다.");
    history.push(message);
    if (!message.tool_calls?.length) return finalText(message.content);
    for (const call of message.tool_calls) {
      let content;
      try {
        content = clip(await runTool(call.function.name, JSON.parse(call.function.arguments || "{}")));
      } catch (error) {
        content = `오류: ${error.message}`;
      }
      history.push({ role: "tool", tool_call_id: call.id, content });
    }
  }
  history.push({ role: "user", content: "도구 호출 한도에 도달했습니다. 지금까지의 도구 결과만으로 답하세요." });
  const data = await postJson(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, { model: config.model, messages: history }, config.apiKey ? { Authorization: `Bearer ${config.apiKey}` } : {}, fetchImpl);
  return finalText(data.choices?.[0]?.message?.content);
}

async function askOllama(config, messages, runTool, { fetch: fetchImpl } = {}) {
  const history = [{ role: "system", content: SYSTEM_PROMPT }, ...messages];
  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const data = await postJson(
      `${config.baseUrl.replace(/\/$/, "")}/api/chat`,
      { model: config.model, messages: history, tools: openAiTools(), stream: false },
      {},
      fetchImpl,
    );
    const message = data.message;
    if (!message) throw new Error("Ollama 응답에 메시지가 없습니다.");
    history.push(message);
    if (!message.tool_calls?.length) return finalText(message.content);
    for (const call of message.tool_calls) {
      let content;
      try {
        const args = typeof call.function.arguments === "string" ? JSON.parse(call.function.arguments) : call.function.arguments;
        content = clip(await runTool(call.function.name, args ?? {}));
      } catch (error) {
        content = `오류: ${error.message}`;
      }
      history.push({ role: "tool", tool_name: call.function.name, content });
    }
  }
  history.push({ role: "user", content: "도구 호출 한도에 도달했습니다. 지금까지의 도구 결과만으로 답하세요." });
  const data = await postJson(`${config.baseUrl.replace(/\/$/, "")}/api/chat`, { model: config.model, messages: history, stream: false }, {}, fetchImpl);
  return finalText(data.message?.content);
}

export async function askLlm(config, messages, runTool, options) {
  if (config.provider === "anthropic") return askAnthropic(config, messages, runTool, options);
  if (config.provider === "openai") return askOpenAi(config, messages, runTool, options);
  if (config.provider === "ollama") return askOllama(config, messages, runTool, options);
  throw new Error("LLM이 설정되지 않았습니다.");
}
