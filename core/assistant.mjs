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
  /원\)|\(원/.test(column.description ?? "")
    ? `${Math.round(value).toLocaleString("ko-KR")}원`
    : `${Number(value).toLocaleString("ko-KR", { maximumFractionDigits: 2 })}${/\(%\)|%/.test(column.description ?? "") ? "%" : ""}`;

const NUMERIC = /INT|DECIMAL|DOUBLE|FLOAT|REAL|NUMERIC/;

// All columns whose name or synonym appears in the question, best (longest, mart-first) matches only.
function matchColumns(state, question, { numeric = false } = {}) {
  const matches = [];
  for (const d of state.datasets.filter((x) => ["mart", "staging"].includes(x.layer)))
    for (const column of d.columns ?? [])
      if (!numeric || NUMERIC.test(column.type))
        for (const word of [column.name, ...(column.synonyms ?? [])]) {
          if (!word || !question.includes(word)) continue;
          matches.push({ dataset: d, column, score: word.length + (d.layer === "mart" ? 10 : 0) });
        }
  const top = Math.max(...matches.map((m) => m.score));
  return matches.filter((m) => m.score === top);
}

function findColumn(state, question, options) {
  return matchColumns(state, question, options)[0];
}

// Confirmed graph entities by name → {model, key, label}, so counts use distinct keys.
function entityDefs(state) {
  const defs = new Map();
  for (const workflow of state.workflows)
    for (const node of workflow.nodes.filter((n) => n.type === "graph"))
      for (const e of node.config.entities ?? []) defs.set(e.name, e);
  return defs;
}

async function categoricalValues(ctx, dataset, cache) {
  if (cache.has(dataset.id)) return cache.get(dataset.id);
  const values = [];
  for (const column of (dataset.columns ?? []).filter((c) => /VARCHAR/.test(c.type) && !c.name.startsWith("_tide_"))) {
    const { rows } = await ctx.warehouse.query(`SELECT DISTINCT CAST(${quoteIdent(column.name)} AS VARCHAR) AS v FROM ${tableRef(dataset.id)} LIMIT 51`);
    if (rows.length <= 50) for (const { v } of rows) if (v && v.length >= 2) values.push({ column: column.name, value: v });
  }
  cache.set(dataset.id, values);
  return values;
}

const unanswered = (answer, datasets = []) => ({ answer, datasets, unanswered: true });

async function aggregate(question, ctx) {
  const state = ctx.getState();
  const agg = AGG.find((a) => a.re.test(question));
  if (!agg) return null;
  const stats = await graphStats(ctx.warehouse);
  const mentioned = stats.entities.filter((e) => position(question, e) >= 0).sort((a, b) => position(question, b) - position(question, a));
  const defs = entityDefs(state);
  let target;
  let dataset;
  let countEntity;
  if (agg.op === "count" && !/별|분포/.test(question) && mentioned.length && defs.has(mentioned[0].entity)) {
    countEntity = defs.get(mentioned[0].entity);
    dataset = state.datasets.find((d) => d.id === countEntity.model);
  } else {
    const candidates = matchColumns(state, question, { numeric: agg.op !== "count" });
    const datasetsHit = [...new Set(candidates.map((c) => c.dataset.id))];
    if (datasetsHit.length > 1)
      return unanswered(`질문의 단어가 여러 데이터셋의 컬럼과 일치해 어느 것을 계산할지 정할 수 없습니다: ${candidates.map((c) => `${c.dataset.id}.${c.column.name}`).join(", ")}. 컬럼 동의어를 하나의 데이터셋에만 두거나 테이블 이름을 함께 적어 주세요.`);
    target = candidates[0];
    if (!target && agg.op !== "count") return null;
    const marts = state.datasets.filter((d) => d.layer === "mart");
    dataset = target?.dataset ?? (marts.length === 1 ? marts[0] : null);
    if (!dataset) return unanswered(`어느 데이터를 셀지 알 수 없습니다. 엔티티 이름(예: ${stats.entities.slice(0, 3).map((e) => e.label || e.entity).join(", ") || "고객"})이나 컬럼 이름을 함께 적어 주세요.`);
  }
  if (!dataset) return null;
  // Rule mode only aggregates within one table; questions spanning entities from other tables are left
  // unanswered rather than answered from the wrong table.
  if (mentioned.some((e) => e.source_table !== dataset.id)) return null;
  const cache = new Map();
  const filters = (await categoricalValues(ctx, dataset, cache)).filter((f) => question.includes(f.value));
  for (const other of state.datasets.filter((d) => d.id !== dataset.id && ["mart", "staging"].includes(d.layer))) {
    const foreign = (await categoricalValues(ctx, other, cache)).find((f) => question.includes(f.value) && !filters.some((x) => x.value === f.value));
    if (foreign)
      return unanswered(`'${foreign.value}' 조건은 ${other.id}.${foreign.column}에만 있어 ${dataset.id} 집계에 적용할 수 없습니다. 조건을 빼고 묻거나, 두 테이블을 합친 마트 모델을 만들거나 LLM을 연결하세요.`, [dataset.id, other.id]);
  }
  const table = tableRef(dataset.id);
  const groupWord = /(\S+?)\s*별/.exec(question)?.[1] ?? (/분포/.test(question) ? /(\S+?)\s*분포/.exec(question)?.[1] : undefined);
  const groupColumn = groupWord && dataset.columns.find((c) => !c.name.startsWith("_tide_") && [c.name, ...(c.synonyms ?? [])].some((w) => w === groupWord || groupWord.endsWith(w)));
  if (groupWord && !groupColumn) return null;
  const where = filters.length ? `WHERE ${filters.map((f) => `CAST(${quoteIdent(f.column)} AS VARCHAR) = ${quoteLiteral(f.value)}`).join(" AND ")}` : "";
  const scope = filters.length ? `${filters.map((f) => f.value).join(", ")} 기준 ` : "";
  const label = target ? (target.column.synonyms?.[0] ?? target.column.name) : "";
  const titleColumn = dataset.columns.find((c) => /^(name|title|.+_name)$/.test(c.name))?.name;
  let sql;
  let answer;
  if (countEntity) {
    sql = `SELECT count(DISTINCT ${quoteIdent(countEntity.key)}) AS value FROM ${table} ${where}`;
    const { rows } = await ctx.warehouse.query(sql);
    answer = `${scope}${countEntity.label || countEntity.name}(${countEntity.name})은 ${Number(rows[0].value).toLocaleString("ko-KR")}개입니다.`;
    return { answer, rows, datasets: [dataset.id], sql };
  }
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
      if (reach.length) {
        parts.push(`${entity.title}(${entity.entity_label})과 연결된 ${wanted.label || wanted.entity} ${reach.length}개: ${reach.map((r) => r.title).join(", ")} (관계: ${reach[0].path})`);
        continue;
      }
      parts.push(`${entity.title}(${entity.entity_label})과 2단계 안에 연결된 ${wanted.label || wanted.entity}이 없어 직접 연결된 정보를 보여 드립니다.`);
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

