import { quoteIdent, quoteLiteral, tableRef } from "./warehouse.mjs";

const ENTITY = /^[A-Z][A-Za-z0-9_]{0,40}$/;
const RELATION = /^[A-Z][A-Z0-9_]{0,40}$/;
const META = /^_tide_/;
const KEY_NAME = /^(id|.+_id|sku|code|.+_code|key|uuid)$/i;
const TITLE_NAME = /^(name|title|label|display_name|.+_name)$/i;
const TABLE_NOISE = new Set(["stg", "staging", "mart", "dim", "fct", "fact", "raw", "latest", "daily", "summary", "current", "clean"]);
const PARTICLES = /(에서|으로|께서|한테|에게|이랑|까지|부터|은|는|이|가|을|를|의|에|와|과|도|로|랑)$/;

const pascal = (text) =>
  text
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1).toLowerCase())
    .join("");
const singular = (word) => (/ies$/.test(word) ? word.replace(/ies$/, "y") : /(ses|xes)$/.test(word) ? word.slice(0, -2) : /[^s]s$/.test(word) ? word.slice(0, -1) : word);

export function validateGraphConfig(node) {
  const c = node.config;
  const where = `${node.label}:`;
  if (!Array.isArray(c.entities) || c.entities.length > 30)
    throw new Error(`${where} 엔티티는 30개까지 정의할 수 있습니다.`);
  const names = new Set();
  for (const e of c.entities) {
    if (!ENTITY.test(e?.name ?? "")) throw new Error(`${where} 엔티티 이름은 영문 대문자로 시작해야 합니다. (예: Product)`);
    if (names.has(e.name)) throw new Error(`${where} 엔티티 '${e.name}'이 중복됩니다.`);
    if (typeof e.model !== "string" || !/^(raw|staging|mart)\.[a-z_][a-z0-9_]*$/.test(e.model)) throw new Error(`${where} ${e.name}의 원본 테이블을 선택하세요.`);
    if (typeof e.key !== "string" || !e.key) throw new Error(`${where} ${e.name}의 키 컬럼을 선택하세요.`);
    if (e.properties != null && (!Array.isArray(e.properties) || e.properties.some((p) => typeof p !== "string")))
      throw new Error(`${where} ${e.name}의 속성 컬럼 목록이 올바르지 않습니다.`);
    names.add(e.name);
  }
  if (!Array.isArray(c.relations ?? [])) throw new Error(`${where} 관계 목록이 올바르지 않습니다.`);
  for (const r of c.relations ?? []) {
    if (!RELATION.test(r?.type ?? "")) throw new Error(`${where} 관계 이름은 영문 대문자·밑줄로 입력하세요. (예: IN_CATEGORY)`);
    if (!names.has(r.from?.entity) || !names.has(r.to?.entity)) throw new Error(`${where} ${r.type} 관계의 출발·도착 엔티티를 확인하세요.`);
    if (typeof r.model !== "string" || !/^(raw|staging|mart)\.[a-z_][a-z0-9_]*$/.test(r.model)) throw new Error(`${where} ${r.type} 관계의 원본 테이블을 선택하세요.`);
    if (typeof r.from.column !== "string" || typeof r.to.column !== "string" || !r.from.column || !r.to.column)
      throw new Error(`${where} ${r.type} 관계의 연결 컬럼을 선택하세요.`);
  }
}

async function ensureGraphTables(warehouse) {
  await warehouse.run(`CREATE TABLE IF NOT EXISTS graph.nodes (
    id VARCHAR, entity VARCHAR, entity_label VARCHAR, key VARCHAR, title VARCHAR, properties JSON,
    source_table VARCHAR, workflow_id VARCHAR, run_id VARCHAR, updated_at VARCHAR)`);
  await warehouse.run(`CREATE TABLE IF NOT EXISTS graph.edges (
    source VARCHAR, target VARCHAR, type VARCHAR, label VARCHAR,
    source_table VARCHAR, workflow_id VARCHAR, run_id VARCHAR, updated_at VARCHAR)`);
}

async function assertColumns(warehouse, table, columns, what) {
  const info = await warehouse.tableInfo(table);
  if (!info) throw new Error(`${what}: ${table} 테이블이 없습니다. 이 테이블을 만드는 작업을 먼저 실행하세요.`);
  const names = new Set(info.columns.map((c) => c.name));
  const missing = columns.filter((c) => c && !names.has(c));
  if (missing.length) throw new Error(`${what}: ${table}에 ${missing.join(", ")} 컬럼이 없습니다.`);
}

export async function buildGraph(node, ctx, log) {
  const { warehouse, workflowId, runId } = ctx;
  const { entities, relations = [] } = node.config;
  if (!entities.length) throw new Error("엔티티가 없습니다. 그래프 노드에서 '자동 제안'으로 엔티티를 정하고 저장하세요.");
  await ensureGraphTables(warehouse);
  for (const e of entities) await assertColumns(warehouse, e.model, [e.key, e.title, ...(e.properties ?? [])], e.name);
  for (const r of relations) await assertColumns(warehouse, r.model, [r.from.column, r.to.column], r.type);
  const updatedAt = new Date().toISOString();
  // One transaction: a failed rebuild keeps the previous graph, and readers never see a half-built one.
  let nodeCount = 0;
  let edgeCount = 0;
  const pendingLogs = [];
  await warehouse.transaction(async (tx) => {
    await tx.run("DELETE FROM graph.edges WHERE workflow_id = ?", [workflowId]);
    await tx.run("DELETE FROM graph.nodes WHERE workflow_id = ?", [workflowId]);
    for (const e of entities) {
      const props = (e.properties ?? []).filter((p) => p !== e.key);
      const struct = props.length ? `to_json({${props.map((p) => `${quoteLiteral(p)}: any_value(${quoteIdent(p)})`).join(", ")}})` : "'{}'::JSON";
      const title = e.title ? `any_value(CAST(${quoteIdent(e.title)} AS VARCHAR))` : "NULL";
      await tx.run(
        `INSERT INTO graph.nodes
         SELECT ? || ':' || k, ?, ?, k, coalesce(t, k), props, ?, ?, ?, ?
         FROM (SELECT CAST(${quoteIdent(e.key)} AS VARCHAR) AS k, ${title} AS t, ${struct} AS props
               FROM ${tableRef(e.model)} WHERE ${quoteIdent(e.key)} IS NOT NULL GROUP BY 1)`,
        [e.name, e.name, e.label || e.name, e.model, workflowId, runId, updatedAt],
      );
      const count = (await tx.query("SELECT count(*)::BIGINT AS n FROM graph.nodes WHERE workflow_id = ? AND entity = ?", [workflowId, e.name])).rows[0].n;
      nodeCount += count;
      pendingLogs.push(`엔티티 ${e.name}${e.label ? `(${e.label})` : ""}: ${count.toLocaleString()}개 노드 ← ${e.model}.${e.key}`);
    }
    for (const r of relations) {
      const from = `${quoteLiteral(r.from.entity)} || ':' || CAST(${quoteIdent(r.from.column)} AS VARCHAR)`;
      const to = `${quoteLiteral(r.to.entity)} || ':' || CAST(${quoteIdent(r.to.column)} AS VARCHAR)`;
      const candidates = `SELECT DISTINCT ${from} AS s, ${to} AS t FROM ${tableRef(r.model)} WHERE ${quoteIdent(r.from.column)} IS NOT NULL AND ${quoteIdent(r.to.column)} IS NOT NULL`;
      const total = (await tx.query(`SELECT count(*)::BIGINT AS n FROM (${candidates})`)).rows[0].n;
      await tx.run(
        `INSERT INTO graph.edges
         SELECT s, t, ?, ?, ?, ?, ?, ? FROM (${candidates}) c
         WHERE EXISTS (SELECT 1 FROM graph.nodes n WHERE n.id = c.s AND n.workflow_id = ?)
           AND EXISTS (SELECT 1 FROM graph.nodes n WHERE n.id = c.t AND n.workflow_id = ?)`,
        [r.type, r.label || r.type, r.model, workflowId, runId, updatedAt, workflowId, workflowId],
      );
      const count = (await tx.query("SELECT count(*)::BIGINT AS n FROM graph.edges WHERE workflow_id = ? AND type = ?", [workflowId, r.type])).rows[0].n;
      edgeCount += count;
      pendingLogs.push(`관계 ${r.from.entity} -[${r.type}]-> ${r.to.entity}: ${count.toLocaleString()}개${total > count ? ` (연결 대상이 없는 ${total - count}건 제외)` : ""}`);
    }
  });
  for (const line of pendingLogs) log(line);
  const upstream = [...new Set([...entities, ...relations].map((item) => item.model))];
  const datasets = [];
  for (const id of ["graph.nodes", "graph.edges"]) {
    const info = await warehouse.tableInfo(id);
    datasets.push({ ...info, layer: "graph", upstream });
  }
  return { nodeCount, edgeCount, datasets };
}

// Deterministic mapping suggestion from table shapes. Never persisted until the user confirms it.
export async function suggestGraph(warehouse, tableIds) {
  const tables = [];
  for (const id of tableIds) {
    const info = await warehouse.tableInfo(id);
    if (!info || !info.rowCount) continue;
    const columns = info.columns.filter((c) => !META.test(c.name));
    const stats = (
      await warehouse.query(
        `SELECT ${columns.map((c, i) => `count(DISTINCT ${quoteIdent(c.name)})::BIGINT AS d${i}, count(${quoteIdent(c.name)})::BIGINT AS n${i}`).join(", ")} FROM ${tableRef(id)}`,
      )
    ).rows[0];
    tables.push({
      id,
      rowCount: info.rowCount,
      columns: columns.map((c, i) => ({ ...c, distinct: stats[`d${i}`], nonNull: stats[`n${i}`] })),
    });
  }
  const entities = [];
  const relations = [];
  const byKey = new Map();
  const tableEntity = new Map();
  for (const t of tables) {
    const unique = t.columns.filter((c) => c.nonNull === t.rowCount && c.distinct === t.rowCount);
    const key = unique.find((c) => KEY_NAME.test(c.name) && !TITLE_NAME.test(c.name)) ?? null;
    if (!key) continue;
    const words = t.id.split(".")[1].split("_").filter((w) => !TABLE_NOISE.has(w));
    const fromKey = /^(.+)_id$/.exec(key.name)?.[1];
    let name = pascal(singular(fromKey ?? (words[0] || t.id.split(".")[1])));
    while (entities.some((e) => e.name === name)) name += "X";
    const title =
      t.columns.find((c) => /^(name|title|label|display_name)$/i.test(c.name)) ??
      (fromKey ? t.columns.find((c) => c.name === `${fromKey}_name`) : undefined);
    const entity = {
      name,
      label: "",
      model: t.id,
      key: key.name,
      title: title?.name ?? "",
      properties: t.columns.filter((c) => c.name !== key.name && c.name !== title?.name).map((c) => c.name).slice(0, 12),
      reason: `${t.id}의 ${key.name} 값이 모두 유일합니다.`,
    };
    entities.push(entity);
    byKey.set(key.name, entity);
    tableEntity.set(t.id, entity);
  }
  for (const t of tables) {
    const owner = tableEntity.get(t.id);
    if (!owner) continue;
    for (const c of t.columns) {
      if (c.name === owner.key || c.name === owner.title) continue;
      const target = byKey.get(c.name);
      if (target && target !== owner) {
        relations.push({
          type: `HAS_${target.name.toUpperCase()}`,
          label: "",
          model: t.id,
          from: { entity: owner.name, column: owner.key },
          to: { entity: target.name, column: c.name },
          reason: `${t.id}.${c.name} 값이 ${target.name}의 키와 같은 이름입니다.`,
        });
        continue;
      }
      const categorical =
        /VARCHAR|ENUM/.test(c.type) && c.distinct >= 2 && c.distinct <= 50 && c.distinct <= Math.max(2, t.rowCount * 0.7) && c.distinct < t.rowCount;
      if (!categorical) continue;
      const derivedName = pascal(singular(c.name));
      let derived = entities.find((e) => e.name === derivedName);
      if (!derived) {
        derived = { name: derivedName, label: "", model: t.id, key: c.name, title: c.name, properties: [], reason: `${t.id}.${c.name}은 반복되는 범주 값 ${c.distinct}개입니다.` };
        entities.push(derived);
      } else if (derived.key !== c.name) continue;
      relations.push({
        type: `IN_${c.name.toUpperCase()}`,
        label: "",
        model: t.id,
        from: { entity: owner.name, column: owner.key },
        to: { entity: derived.name, column: c.name },
        reason: `${owner.name}마다 ${c.name} 값이 하나씩 있습니다.`,
      });
      owner.properties = owner.properties.filter((p) => p !== c.name);
    }
  }
  return { entities, relations, tables: tables.map(({ id, rowCount, columns }) => ({ id, rowCount, columns: columns.map((c) => c.name) })) };
}

async function graphReady(warehouse) {
  return Boolean(await warehouse.tableInfo("graph.nodes"));
}

export function searchTerms(text) {
  return [
    ...new Set(
      String(text)
        .toLowerCase()
        .split(/[\s,.?!·'"“”‘’()[\]{}:;/]+/)
        .map((term) => (term.length > 2 ? term.replace(PARTICLES, "") : term))
        .filter((term) => term.length >= 2 || /\d/.test(term)),
    ),
  ].slice(0, 12);
}

export async function searchEntities(warehouse, text, { entity, limit = 10 } = {}) {
  if (!(await graphReady(warehouse))) return [];
  const terms = searchTerms(text);
  if (!terms.length) {
    if (!entity) return [];
    const { rows } = await warehouse.query(
      `SELECT DISTINCT ON (id) id, entity, entity_label, key, title, CAST(properties AS VARCHAR) AS properties, source_table, run_id, updated_at, 0 AS score
       FROM graph.nodes WHERE entity = ? ORDER BY id LIMIT ${Math.min(Number(limit) || 10, 50)}`,
      [entity],
    );
    return rows.map(parseNode);
  }
  const score = terms
    .map(() => `(CASE WHEN lower(title) = ? THEN 6 WHEN lower(title) LIKE ? THEN 4 ELSE 0 END + CASE WHEN lower(key) = ? THEN 5 ELSE 0 END + CASE WHEN lower(CAST(properties AS VARCHAR)) LIKE ? THEN 1 ELSE 0 END + CASE WHEN lower(entity) = ? OR lower(entity_label) = ? THEN 2 ELSE 0 END)`)
    .join(" + ");
  const params = terms.flatMap((t) => [t, `%${t}%`, t, `%${t}%`, t, t]);
  const { rows } = await warehouse.query(
    `SELECT * FROM (
       SELECT DISTINCT ON (id) id, entity, entity_label, key, title, CAST(properties AS VARCHAR) AS properties, source_table, run_id, updated_at, ${score} AS score
       FROM graph.nodes ${entity ? "WHERE entity = ?" : ""}
     ) WHERE score > 0 ORDER BY score DESC, title LIMIT ${Math.min(Number(limit) || 10, 50)}`,
    [...params, ...(entity ? [entity] : [])],
  );
  return rows.map(parseNode);
}

function parseNode(row) {
  return { ...row, properties: typeof row.properties === "string" ? JSON.parse(row.properties) : row.properties, updated_at: String(row.updated_at) };
}

export async function getEntity(warehouse, id, { limit = 50 } = {}) {
  if (!(await graphReady(warehouse))) return null;
  const { rows } = await warehouse.query(
    "SELECT DISTINCT ON (id) id, entity, entity_label, key, title, CAST(properties AS VARCHAR) AS properties, source_table, run_id, updated_at FROM graph.nodes WHERE id = ?",
    [id],
  );
  if (!rows.length) return null;
  const cap = Math.min(Number(limit) || 50, 300);
  const edges = await warehouse.query(
    `SELECT DISTINCT e.type, e.label, 'out' AS direction, n.id, n.entity, n.title, e.source_table FROM graph.edges e JOIN graph.nodes n ON n.id = e.target WHERE e.source = ?
     UNION
     SELECT DISTINCT e.type, e.label, 'in' AS direction, n.id, n.entity, n.title, e.source_table FROM graph.edges e JOIN graph.nodes n ON n.id = e.source WHERE e.target = ?
     ORDER BY type, direction, title LIMIT ${cap + 1}`,
    [id, id],
  );
  return { ...parseNode(rows[0]), neighbors: edges.rows.slice(0, cap), truncated: edges.rows.length > cap };
}

export async function subgraph(warehouse, { ids = [], entity, limit = 200 } = {}) {
  if (!(await graphReady(warehouse))) return { nodes: [], edges: [] };
  const cap = Math.min(Number(limit) || 200, 300);
  let seed;
  if (ids.length) seed = ids;
  else {
    const { rows } = await warehouse.query(
      `SELECT DISTINCT id FROM graph.nodes ${entity ? "WHERE entity = ?" : ""} ORDER BY id LIMIT ${cap}`,
      entity ? [entity] : [],
    );
    seed = rows.map((r) => r.id);
  }
  if (!seed.length) return { nodes: [], edges: [] };
  const list = seed.map(quoteLiteral).join(", ");
  const edges = (
    await warehouse.query(
      `SELECT DISTINCT source, target, type, label FROM graph.edges WHERE source IN (${list}) OR target IN (${list}) LIMIT ${cap * 3}`,
    )
  ).rows;
  const nodeIds = [...new Set([...seed, ...edges.flatMap((e) => [e.source, e.target])])].slice(0, cap);
  const nodes = (
    await warehouse.query(
      `SELECT DISTINCT ON (id) id, entity, entity_label, key, title, source_table FROM graph.nodes WHERE id IN (${nodeIds.map(quoteLiteral).join(", ")})`,
    )
  ).rows;
  const present = new Set(nodes.map((n) => n.id));
  return { nodes, edges: edges.filter((e) => present.has(e.source) && present.has(e.target)), truncated: nodeIds.length >= cap };
}

export async function graphStats(warehouse) {
  if (!(await graphReady(warehouse))) return { entities: [], relations: [], nodeCount: 0, edgeCount: 0 };
  const entities = (await warehouse.query("SELECT entity, any_value(entity_label) AS label, count(DISTINCT id)::BIGINT AS count, any_value(source_table) AS source_table FROM graph.nodes GROUP BY 1 ORDER BY 1")).rows;
  const relations = (
    await warehouse.query(
      "SELECT e.type, any_value(e.label) AS label, split_part(any_value(e.source), ':', 1) AS from_entity, split_part(any_value(e.target), ':', 1) AS to_entity, count(*)::BIGINT AS count FROM graph.edges e GROUP BY 1 ORDER BY 1",
    )
  ).rows;
  return {
    entities,
    relations,
    nodeCount: entities.reduce((s, e) => s + e.count, 0),
    edgeCount: relations.reduce((s, r) => s + r.count, 0),
  };
}

// Lineage is derived from persisted dataset metadata and confirmed graph configs, not guessed.
export function lineageGraph(state) {
  const nodes = new Map();
  const edges = [];
  const add = (node) => nodes.set(node.id, { ...nodes.get(node.id), ...node });
  for (const d of state.datasets ?? []) {
    add({ id: d.id, kind: "dataset", layer: d.layer, label: d.id, rowCount: d.rowCount, updatedAt: d.updatedAt, runId: d.runId, workflowId: d.workflowId });
    if (d.origin) {
      const originId = `origin:${d.origin.label}`;
      add({ id: originId, kind: "origin", layer: "origin", label: d.origin.label });
      edges.push({ source: originId, target: d.id, type: "LOADED_INTO" });
    }
    for (const up of d.upstream ?? []) if (d.layer !== "graph") edges.push({ source: up, target: d.id, type: "DERIVED_INTO" });
  }
  for (const workflow of state.workflows ?? [])
    for (const node of workflow.nodes.filter((n) => n.type === "graph")) {
      for (const e of node.config.entities ?? []) {
        const id = `entity:${e.name}`;
        add({ id, kind: "entity", layer: "graph", label: e.label ? `${e.name} (${e.label})` : e.name, workflowId: workflow.id });
        edges.push({ source: e.model, target: id, type: "MAPPED_TO" });
      }
      for (const r of node.config.relations ?? []) {
        const id = `relation:${r.type}`;
        add({ id, kind: "relation", layer: "graph", label: `${r.from.entity} -[${r.type}]-> ${r.to.entity}`, workflowId: workflow.id });
        edges.push({ source: r.model, target: id, type: "MAPPED_TO" });
      }
    }
  for (const e of edges) if (!nodes.has(e.source)) add({ id: e.source, kind: "dataset", layer: e.source.split(".")[0], label: e.source, missing: true });
  const unique = [...new Map(edges.map((e) => [`${e.source}>${e.target}`, e])).values()];
  return { nodes: [...nodes.values()], edges: unique };
}

export function lineageOf(state, target) {
  const graph = lineageGraph(state);
  let id = target;
  if (/^[A-Z][A-Za-z0-9_]*(:|$)/.test(target)) id = `entity:${target.split(":")[0]}`;
  if (!graph.nodes.some((n) => n.id === id)) return null;
  const keep = new Set([id]);
  let frontier = [id];
  while (frontier.length) {
    const next = [];
    for (const current of frontier)
      for (const e of graph.edges)
        if (e.target === current && !keep.has(e.source)) {
          keep.add(e.source);
          next.push(e.source);
        }
    frontier = next;
  }
  const nodes = graph.nodes.filter((n) => keep.has(n.id));
  const edges = graph.edges.filter((e) => keep.has(e.source) && keep.has(e.target));
  const label = new Map(nodes.map((n) => [n.id, n.label]));
  const paths = [];
  const walk = (current, suffix) => {
    const parents = edges.filter((e) => e.target === current).map((e) => e.source);
    if (!parents.length || paths.length >= 20) return paths.push([current, ...suffix]);
    for (const parent of parents) walk(parent, [current, ...suffix]);
  };
  walk(id, []);
  const summary = paths.map((p) => p.map((n) => label.get(n)).join(" → ")).join("\n");
  return { target: id, nodes, edges, paths: paths.map((p) => p.map((n) => label.get(n))), summary };
}
