import { callTool, sourcesFor } from "./tools.mjs";
import { searchEntities, getEntity, graphStats, lineageOf } from "./graph.mjs";
import { askLlm } from "./llm.mjs";
import { quoteIdent, quoteLiteral, tableRef } from "./warehouse.mjs";

const LINEAGE = /어디서|출처|원천|리니지|lineage|계보|어떻게 만들|근거 데이터/i;
const AGG = [
  { op: "min", re: /많이 내린|많이 떨어|많이 하락|크게 내린|크게 떨어/ },
  { op: "max", re: /가장 많이|가장 높|최대|최고|제일 많|제일 높|가장 비싼|제일 비싼/ },
  { op: "min", re: /가장 적|가장 낮|최소|최저|제일 적|제일 낮|가장 싼|제일 싼/ },
  { op: "avg", re: /평균/ },
  { op: "sum", re: /합계|총합|총 |전체 합|합산/ },
  { op: "count", re: /몇 개|몇 명|몇 건|개수|건수|몇개|몇명|분포|\s수(?:는|를|가|$|\?)/ },
];
const position = (question, e) => Math.max(e.label ? question.lastIndexOf(e.label) : -1, question.toLowerCase().lastIndexOf(e.entity.toLowerCase()));
const won = (value, column) =>
  /원\)|\(원/.test(column.description ?? "") ? `${Math.round(value).toLocaleString("ko-KR")}원` : Number(value).toLocaleString("ko-KR", { maximumFractionDigits: 2 });

const NUMERIC = /INT|DECIMAL|DOUBLE|FLOAT|REAL|NUMERIC/;

function findColumn(state, question, { numeric = false } = {}) {
  let best;
  for (const d of state.datasets.filter((x) => ["mart", "staging"].includes(x.layer)))
    for (const column of d.columns ?? [])
      if (!numeric || NUMERIC.test(column.type))
      for (const word of [column.name, ...(column.synonyms ?? [])]) {
        if (!word || !question.includes(word)) continue;
        const score = word.length + (d.layer === "mart" ? 10 : 0);
        if (!best || score > best.score) best = { dataset: d, column, score };
      }
  return best;
}

async function aggregate(question, ctx) {
  const state = ctx.getState();
  const agg = AGG.find((a) => a.re.test(question));
  const target = findColumn(state, question, { numeric: agg?.op !== "count" });
  if (!agg || (!target && agg.op !== "count")) return null;
  const dataset = target?.dataset ?? state.datasets.find((d) => d.layer === "mart");
  if (!dataset) return null;
  // Rule mode only aggregates within one table; questions spanning entities from other tables are left
  // unanswered rather than answered from the wrong table.
  const stats = await graphStats(ctx.warehouse);
  if (stats.entities.some((e) => position(question, e) >= 0 && e.source_table !== dataset.id)) return null;
  const table = tableRef(dataset.id);
  const groupWord = /(\S+?)\s*별/.exec(question)?.[1] ?? (/분포/.test(question) ? /(\S+?)\s*분포/.exec(question)?.[1] : undefined);
  const groupColumn = groupWord && dataset.columns.find((c) => !c.name.startsWith("_tide_") && [c.name, ...(c.synonyms ?? [])].some((w) => w === groupWord || groupWord.endsWith(w)));
  if (groupWord && !groupColumn) return null;
  const filters = [];
  for (const column of dataset.columns.filter((c) => /VARCHAR/.test(c.type) && !c.name.startsWith("_tide_"))) {
    const { rows } = await ctx.warehouse.query(`SELECT DISTINCT CAST(${quoteIdent(column.name)} AS VARCHAR) AS v FROM ${table} LIMIT 51`);
    if (rows.length > 50) continue;
    for (const { v } of rows) if (v && v.length >= 2 && question.includes(v)) filters.push({ column: column.name, value: v });
  }
  const where = filters.length ? `WHERE ${filters.map((f) => `CAST(${quoteIdent(f.column)} AS VARCHAR) = ${quoteLiteral(f.value)}`).join(" AND ")}` : "";
  const scope = filters.length ? `${filters.map((f) => f.value).join(", ")} 기준 ` : "";
  const label = target ? (target.column.synonyms?.[0] ?? target.column.name) : "";
  const titleColumn = dataset.columns.find((c) => /^(name|title|.+_name)$/.test(c.name))?.name;
  let sql;
  let answer;
  if (groupColumn) {
    const g = quoteIdent(groupColumn.name);
    const expr = agg.op === "count" ? "count(*)" : `${agg.op}(${quoteIdent(target.column.name)})`;
    sql = `SELECT ${g} AS ${g}, ${expr} AS value, count(*) AS row_count FROM ${table} ${where} GROUP BY 1 ORDER BY value DESC NULLS LAST LIMIT 50`;
    const { rows } = await ctx.warehouse.query(sql);
    const opLabel = { avg: "평균", sum: "합계", max: "최대", min: "최소", count: "건수" }[agg.op];
    const fmt = (v) => (agg.op === "count" ? `${Number(v).toLocaleString("ko-KR")}건` : won(v, target.column));
    const groupLabel = groupColumn.synonyms?.[0] ?? groupColumn.name;
    answer = rows.length
      ? `${scope}${groupLabel}별 ${agg.op === "count" ? "" : `${label} `}${opLabel}: ${rows.map((r) => `${r[groupColumn.name]} ${fmt(r.value)}`).join(", ")}`
      : `${scope}조회할 데이터가 없습니다.`;
    return { answer, rows, datasets: [dataset.id], sql };
  }
  if (agg.op === "max" || agg.op === "min") {
    const exclude = dataset.columns.some((c) => c.name === "_tide_row") ? " EXCLUDE (_tide_row, _tide_loaded_at)" : "";
    sql = `SELECT *${exclude} FROM ${table} ${where} ORDER BY ${quoteIdent(target.column.name)} ${agg.op === "max" ? "DESC" : "ASC"} NULLS LAST LIMIT 5`;
    const { rows } = await ctx.warehouse.query(sql);
    if (!rows.length) return { answer: `${scope}조회할 데이터가 없습니다.`, rows, datasets: [dataset.id], sql };
    const top = rows[0];
    answer = `${scope}${label} 값이 ${agg.op === "max" ? "가장 높은" : "가장 낮은"} 항목은 ${titleColumn ? `${top[titleColumn]}` : JSON.stringify(top)}(${label} ${won(top[target.column.name], target.column)})입니다.`;
    return { answer, rows, datasets: [dataset.id], sql };
  }
  const expr = agg.op === "count" ? "count(*)" : `${agg.op}(${quoteIdent(target.column.name)})`;
  sql = `SELECT ${expr} AS value, count(*) AS row_count FROM ${table} ${where}`;
  const { rows } = await ctx.warehouse.query(sql);
  const value = rows[0].value;
  answer =
    agg.op === "count"
      ? `${scope}${dataset.id}에는 ${Number(value).toLocaleString("ko-KR")}건이 있습니다.`
      : value == null
        ? `${scope}계산할 값이 없습니다.`
        : `${scope}${label}의 ${agg.op === "avg" ? "평균은" : "합계는"} ${won(value, target.column)}입니다. (${rows[0].row_count}건 기준)`;
  return { answer, rows, datasets: [dataset.id], sql };
}

async function pathTo(warehouse, fromId, entity, maxDepth = 2) {
  const { rows } = await warehouse.query(
    `WITH RECURSIVE walk(id, depth, path) AS (
       SELECT ?::VARCHAR, 0, ''::VARCHAR
       UNION ALL
       SELECT CASE WHEN e.source = w.id THEN e.target ELSE e.source END, w.depth + 1,
              w.path || CASE WHEN w.path = '' THEN '' ELSE ', ' END || e.label
       FROM walk w JOIN graph.edges e ON e.source = w.id OR e.target = w.id
       WHERE w.depth < ?
     )
     SELECT DISTINCT ON (n.id) n.id, n.title, n.entity, w.path, w.depth
     FROM walk w JOIN graph.nodes n ON n.id = w.id
     WHERE n.entity = ? AND n.id <> ? ORDER BY n.id, w.depth LIMIT 50`,
    [fromId, maxDepth, entity, fromId],
  );
  return rows;
}

async function explore(question, ctx) {
  const stats = await graphStats(ctx.warehouse);
  if (!stats.nodeCount) return null;
  const hits = await searchEntities(ctx.warehouse, question, { limit: 10 });
  const named = hits.filter((h) => h.score >= 4);
  const mentionedTypes = stats.entities.filter((e) => position(question, e) >= 0).sort((a, b) => position(question, b) - position(question, a));
  if (!named.length) {
    if (!mentionedTypes.length) return null;
    const type = mentionedTypes[0];
    const listing = /목록|누구|어떤|알려|보여|있어|뭐|무엇/.test(question) && !/분포|비율|가장|많이|적게|순위/.test(question);
    const scored = await searchEntities(ctx.warehouse, question, { entity: type.entity, limit: 50 });
    const best = scored.filter((h) => h.score === scored[0]?.score);
    const filtered = best.length && best.length < type.count;
    const examples = filtered ? best.map((h) => h.title) : (await searchEntities(ctx.warehouse, "", { entity: type.entity, limit: 10 })).map((h) => h.title);
    return {
      answer: listing
        ? filtered
          ? `질문 조건과 일치하는 ${type.label || type.entity} ${best.length}개: ${examples.join(", ")} (전체 ${type.count}개 중)`
          : `${type.label || type.entity}(${type.entity})은 ${type.count}개입니다: ${examples.join(", ")}${type.count > examples.length ? " …" : ""}`
        : `규칙 모드로는 이 질문을 계산하지 못했습니다. 참고로 ${type.label || type.entity}(${type.entity})은 ${type.count}개입니다. 여러 조건을 묶는 질문은 LLM을 연결하거나 데이터셋의 SQL 콘솔을 사용하세요.`,
      entities: [],
      datasets: [type.source_table],
      unanswered: !listing,
    };
  }
  const top = named.filter((h) => h.score === named[0].score).slice(0, 3);
  const parts = [];
  const datasets = [];
  for (const hit of top) {
    const entity = await getEntity(ctx.warehouse, hit.id, { limit: 100 });
    datasets.push(entity.source_table, ...entity.neighbors.map((n) => n.source_table));
    const wanted = mentionedTypes.find((t) => t.entity !== entity.entity);
    if (wanted) {
      const reach = await pathTo(ctx.warehouse, entity.id, wanted.entity);
      parts.push(
        reach.length
          ? `${entity.title}(${entity.entity_label})과 연결된 ${wanted.label || wanted.entity} ${reach.length}개: ${reach.map((r) => r.title).join(", ")} (관계: ${reach[0].path})`
          : `${entity.title}(${entity.entity_label})과 2단계 안에 연결된 ${wanted.label || wanted.entity}이 없습니다.`,
      );
      continue;
    }
    const props = Object.entries(entity.properties ?? {}).map(([k, v]) => `${k} ${v}`).join(", ");
    const grouped = new Map();
    for (const n of entity.neighbors) {
      const key = `${n.direction === "in" ? "←" : ""}${n.label}`;
      grouped.set(key, [...(grouped.get(key) ?? []), n.title]);
    }
    const rel = [...grouped].map(([label, titles]) => `${label}: ${titles.slice(0, 8).join(", ")}${titles.length > 8 ? ` 외 ${titles.length - 8}개` : ""}`).join(" / ");
    parts.push(`${entity.title}(${entity.entity_label}, ${entity.id})${props ? ` — ${props}` : ""}${rel ? `. 관계 — ${rel}` : ""}`);
  }
  return { answer: parts.join("\n"), entities: top.map((h) => ({ id: h.id, title: h.title, entity: h.entity })), datasets };
}

async function answerWithRules(question, ctx) {
  const state = ctx.getState();
  if (LINEAGE.test(question)) {
    const stats = await graphStats(ctx.warehouse);
    const entity = stats.entities.filter((e) => position(question, e) >= 0).sort((a, b) => position(question, b) - position(question, a))[0];
    const column = findColumn(state, question);
    const target = state.datasets.find((d) => question.includes(d.id))?.id ?? (entity ? entity.entity : column?.dataset.id);
    const lineage = target && lineageOf(state, target);
    if (lineage)
      return {
        answer: `${target}의 출처 경로 ${lineage.paths.length}개:\n${lineage.summary}`,
        lineage,
        datasets: lineage.nodes.filter((n) => n.kind === "dataset").map((n) => n.id),
      };
  }
  const agg = await aggregate(question, ctx);
  if (agg) return agg;
  const found = await explore(question, ctx);
  if (found) return found;
  if (!state.datasets.length)
    return { answer: "아직 적재된 데이터가 없습니다. 워크플로를 먼저 실행하세요.", datasets: [], unanswered: true };
  return {
    answer:
      "규칙 모드에서는 이 질문을 해석하지 못했습니다. 엔티티 이름(예: 김민수, 전자기기), 집계(평균·합계·최대·최소·개수 + 컬럼 이름), 출처(어디서 왔어?) 질문을 지원합니다. 자유로운 질문은 AI 설정에서 LLM을 연결하세요.",
    datasets: [],
    unanswered: true,
  };
}

// The single entry point used by the UI chat, the HTTP API and the MCP `ask` tool.
export async function ask(question, ctx, { history = [], llm, fetch } = {}) {
  if (typeof question !== "string" || !question.trim() || question.length > 2000) throw new Error("질문을 1~2,000자로 입력하세요.");
  const started = Date.now();
  const touched = [];
  const toolCalls = [];
  let result;
  let mode = "rules";
  if (llm?.ready) {
    mode = `llm:${llm.provider}`;
    const runTool = async (name, input) => {
      toolCalls.push({ name, input });
      const { result: value, datasets } = await callTool(name, input, ctx);
      touched.push(...datasets);
      return value;
    };
    const messages = [
      ...history.filter((m) => ["user", "assistant"].includes(m?.role) && typeof m.content === "string").slice(-10),
      { role: "user", content: question.trim() },
    ];
    result = { answer: await askLlm(llm, messages, runTool, { fetch }), datasets: [] };
  } else result = await answerWithRules(question.trim(), ctx);
  const sources = sourcesFor(ctx.getState(), [...result.datasets, ...touched].filter(Boolean));
  return {
    answer: result.answer,
    mode,
    sources,
    entities: result.entities ?? [],
    rows: result.rows,
    sql: result.sql,
    lineage: result.lineage,
    toolCalls,
    unanswered: Boolean(result.unanswered),
    durationMs: Date.now() - started,
    ...(mode === "rules" && llm && !llm.ready && llm.provider !== "none" ? { notice: `LLM 설정이 완료되지 않아 규칙 모드로 답했습니다: ${llm.missing}` } : {}),
  };
}

