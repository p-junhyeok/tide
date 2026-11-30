import { TOOL_DEFS, callTool } from "../core/tools.mjs";

export const MCP_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const ASK_TOOL = {
  name: "ask",
  description:
    "Tide 지식베이스에 한국어 질문을 하고, 출처(데이터셋·갱신 시각·실행 ID)가 붙은 답을 받습니다. 직접 그래프와 SQL을 탐색하려면 다른 도구를 쓰세요.",
  inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"], additionalProperties: false },
};
const READ_ONLY = { readOnlyHint: true, openWorldHint: false };

const rpcError = (id, code, message) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

// Handles one JSON-RPC message. Returns null for notifications (no response body).
// deps: {toolContext: () => ctx, ask: (question) => answer, version}
export async function handleMcpMessage(message, deps) {
  if (Array.isArray(message)) return rpcError(null, -32600, "Batch requests are not supported (MCP 2025-06-18).");
  if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string")
    return rpcError(message?.id, -32600, "Invalid Request");
  const { id, method, params = {} } = message;
  const isNotification = id === undefined;
  try {
    let result;
    if (method === "initialize") {
      const requested = params.protocolVersion;
      result = {
        protocolVersion: MCP_VERSIONS.includes(requested) ? requested : MCP_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "tide", title: "Tide 데이터 지식베이스", version: deps.version },
        instructions:
          "Tide 웨어하우스와 지식 그래프를 조회합니다. 먼저 graph_overview나 list_datasets로 구조를 보고, search_entities → get_entity로 그래프를 탐색하고, 집계는 query_sql, 출처는 lineage를 쓰세요.",
      };
    } else if (method === "ping") result = {};
    else if (method.startsWith("notifications/")) return null;
    else if (method === "tools/list")
      result = { tools: [...TOOL_DEFS, ASK_TOOL].map((tool) => ({ ...tool, annotations: { title: tool.name, ...READ_ONLY } })) };
    else if (method === "tools/call") {
      const name = params.name;
      const args = params.arguments ?? {};
      if (typeof name !== "string" || ![...TOOL_DEFS, ASK_TOOL].some((tool) => tool.name === name)) return rpcError(id, -32602, `Unknown tool: ${name}`);
      if (typeof args !== "object" || Array.isArray(args)) return rpcError(id, -32602, "arguments must be an object");
      try {
        if (name === "ask" && (typeof args.question !== "string" || !args.question.trim() || Object.keys(args).some((k) => k !== "question")))
          throw new Error("question(문자열) 하나만 입력하세요.");
        const value = name === "ask" ? await deps.ask(args.question) : (await callTool(name, args, deps.toolContext())).result;
        const structured = Array.isArray(value) ? { items: value } : value;
        result = { content: [{ type: "text", text: JSON.stringify(value, null, 2) }], structuredContent: structured, isError: false };
      } catch (error) {
        result = { content: [{ type: "text", text: error.message }], isError: true };
      }
    } else return isNotification ? null : rpcError(id, -32601, `Method not found: ${method}`);
    return isNotification ? null : { jsonrpc: "2.0", id, result };
  } catch (error) {
    return isNotification ? null : rpcError(id, -32603, error.message);
  }
}

// DNS-rebinding guard: browsers always send Origin; only same-host local origins may call /mcp.
export function allowedMcpOrigin(origin, host) {
  if (!origin) return true;
  try {
    const url = new URL(origin);
    return ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.host === host;
  } catch {
    return false;
  }
}
