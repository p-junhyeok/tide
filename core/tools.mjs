import { searchEntities, getEntity, lineageOf, graphStats } from "./graph.mjs";

// One tool catalogue shared by the MCP server, the LLM tool loop and the rule-based assistant.
export const TOOL_DEFS = [
  {
    name: "graph_overview",
    description: "지식 그래프에 어떤 엔티티 종류와 관계 종류가 몇 개씩 있는지 요약합니다. 질문을 시작할 때 먼저 호출하세요.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "search_entities",
    description: "지식 그래프에서 이름·키·속성이 질문과 일치하는 엔티티를 찾습니다. 예: '김민수', '전자기기', 'SKU-001'.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "검색어" },
        entity: { type: "string", description: "엔티티 종류로 제한 (예: Product)" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  },
  {
    name: "get_entity",
    description: "엔티티 ID(예: Customer:C-001)의 속성, 연결된 이웃과 관계, 출처 테이블을 반환합니다.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 300 } },
      required: ["id"],
      additionalProperties: false,
    },
  },
  {
    name: "lineage",
    description: "데이터셋(예: mart.product_latest) 또는 엔티티(예: Product)가 어떤 원천과 모델을 거쳐 만들어졌는지 리니지를 반환합니다.",
    inputSchema: { type: "object", properties: { target: { type: "string" } }, required: ["target"], additionalProperties: false },
  },
  {
    name: "list_datasets",
    description: "웨어하우스의 데이터셋 목록과 컬럼 설명·동의어, 건수, 갱신 시각을 반환합니다. SQL을 쓰기 전에 호출하세요.",
    inputSchema: { type: "object", properties: { layer: { type: "string", enum: ["raw", "staging", "mart", "graph"] } }, additionalProperties: false },
  },
  {
    name: "query_sql",
    description: "DuckDB SQL SELECT 문 하나를 읽기 전용으로 실행합니다. raw, staging, mart, graph 스키마의 테이블만 쓸 수 있고 최대 200행을 반환합니다. graph.nodes(id, entity, key, title, properties JSON), graph.edges(source, target, type, label)도 조회할 수 있습니다.",
    inputSchema: {
      type: "object",
      properties: { sql: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 200 } },
      required: ["sql"],
      additionalProperties: false,
    },
  },
];

const datasetSummary = (d) => ({
  id: d.id,
  layer: d.layer,
  description: d.description || undefined,
  rowCount: d.rowCount,
  updatedAt: d.updatedAt,
  runId: d.runId,
  origin: d.origin?.label,
  columns: d.columns?.filter((c) => !c.name.startsWith("_tide_")).map((c) => ({
    name: c.name,
    type: c.type,
    ...(c.description ? { description: c.description } : {}),
    ...(c.synonyms?.length ? { synonyms: c.synonyms } : {}),
  })),
});

// Minimal JSON Schema check for the subset the tool schemas use (object, string, integer, enum,
// required, additionalProperties: false) so agents get a clear error instead of a silent default.
export function validateToolInput(name, input) {
  const def = TOOL_DEFS.find((tool) => tool.name === name);
  if (!def) throw new Error(`알 수 없는 도구입니다: ${name}`);
  if (input == null) input = {};
  if (typeof input !== "object" || Array.isArray(input)) throw new Error("arguments는 JSON 객체여야 합니다.");
  const { properties = {}, required = [] } = def.inputSchema;
  for (const key of required) if (input[key] == null) throw new Error(`${key}가 필요합니다.`);
  for (const [key, value] of Object.entries(input)) {
    const rule = properties[key];
    if (!rule) throw new Error(`${name}에는 ${key} 인자가 없습니다. 사용 가능: ${Object.keys(properties).join(", ") || "(없음)"}`);
    if (rule.type === "string" && (typeof value !== "string" || !value.trim())) throw new Error(`${key}는 비어 있지 않은 문자열이어야 합니다.`);
    if (rule.type === "integer" && (!Number.isInteger(value) || value < (rule.minimum ?? -Infinity) || value > (rule.maximum ?? Infinity)))
      throw new Error(`${key}는 ${rule.minimum}~${rule.maximum} 사이 정수여야 합니다.`);
    if (rule.enum && !rule.enum.includes(value)) throw new Error(`${key}는 ${rule.enum.join(", ")} 중 하나여야 합니다.`);
  }
  return input;
}

// ctx: {warehouse, getState: () => state}. Returns {result, datasets: [ids touched]}.
export async function callTool(name, rawInput, ctx) {
  const input = validateToolInput(name, rawInput);
  const { warehouse } = ctx;
  const state = ctx.getState();
  switch (name) {
    case "graph_overview": {
      const stats = await graphStats(warehouse);
      return { result: stats, datasets: stats.nodeCount ? ["graph.nodes", "graph.edges"] : [] };
    }
    case "search_entities": {
      if (typeof input.query !== "string" || !input.query.trim()) throw new Error("query가 필요합니다.");
      const rows = await searchEntities(warehouse, input.query, { entity: input.entity, limit: input.limit });
      return { result: rows, datasets: [...new Set(rows.map((r) => r.source_table))] };
    }
    case "get_entity": {
      const entity = await getEntity(warehouse, String(input.id ?? ""), { limit: input.limit });
      if (!entity) throw new Error(`엔티티 ${input.id}를 찾을 수 없습니다. search_entities로 ID를 먼저 확인하세요.`);
      return { result: entity, datasets: [...new Set([entity.source_table, ...entity.neighbors.map((n) => n.source_table)])] };
    }
    case "lineage": {
      const lineage = lineageOf(state, String(input.target ?? ""));
      if (!lineage) throw new Error(`${input.target}의 리니지를 찾을 수 없습니다. list_datasets 또는 graph_overview로 이름을 확인하세요.`);
      return { result: lineage, datasets: lineage.nodes.filter((n) => n.kind === "dataset").map((n) => n.id) };
    }
    case "list_datasets": {
      const list = state.datasets.filter((d) => !input.layer || d.layer === input.layer).map(datasetSummary);
      return { result: list, datasets: [] };
    }
    case "query_sql": {
      const { columns, rows, tables } = await warehouse.select(String(input.sql ?? ""), { limit: Math.min(input.limit ?? 200, 200) });
      return { result: { columns, rows, rowCount: rows.length, sources: sourcesFor(state, tables) }, datasets: tables };
    }
    default:
      throw new Error(`알 수 없는 도구입니다: ${name}`);
  }
}

export function sourcesFor(state, datasetIds) {
  return [...new Set(datasetIds)]
    .map((id) => state.datasets.find((d) => d.id === id))
    .filter(Boolean)
    .map((d) => ({ datasetId: d.id, layer: d.layer, updatedAt: d.updatedAt, runId: d.runId, workflowId: d.workflowId }));
}
