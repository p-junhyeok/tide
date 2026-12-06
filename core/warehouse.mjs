import { DuckDBInstance } from "@duckdb/node-api";
import { writeFile, rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

export const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;
export const SCHEMAS = ["raw", "staging", "mart", "graph"];
const QUERYABLE = new Set(SCHEMAS);
const NUMERIC = /^(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT|UHUGEINT|DECIMAL|FLOAT|DOUBLE)/;
const DENIED_FUNCTIONS = /^(getenv|read_|glob|parquet_|sniff_csv|query$|query_table|current_setting|duckdb_secrets|which_secret|install|load)/i;

export const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
export const quoteLiteral = (value) => `'${String(value).replaceAll("'", "''")}'`;

// DuckDB errors are English and may echo Tide's wrapper SQL; keep the useful part, in Korean.
export function friendlySqlError(error) {
  const raw = String(error?.message ?? error);
  const first = raw.split("\n")[0].replace(/\s*\(?SELECT \* FROM \(.*$/s, "").trim();
  let m;
  if ((m = /Referenced column "([^"]+)" not found[^!]*!(?:.*Candidate bindings: (.*))?/s.exec(raw)))
    return `컬럼 "${m[1]}"을(를) 찾을 수 없습니다.${m[2] ? ` 비슷한 컬럼: ${m[2].split("\n")[0].trim()}` : ""}`;
  if ((m = /Table with name ([^\s!]+) does not exist/.exec(raw))) return `테이블 ${m[1]}이(가) 없습니다. 앞 단계 작업을 먼저 실행했는지 확인하세요.`;
  if ((m = /syntax error at or near "?([^"\n]*)"?/.exec(raw))) return `SQL 문법 오류: "${m[1]}" 근처를 확인하세요.`;
  if ((m = /Could not convert string '([^']*)' to (\w+)/.exec(raw))) return `값 '${m[1]}'을(를) ${m[2]} 형식으로 바꿀 수 없습니다. try_cast(...)를 사용해 보세요.`;
  if (/must appear in the GROUP BY clause/.test(raw)) return `GROUP BY에 없는 컬럼을 집계 없이 선택했습니다. (${first})`;
  return first;
}

export function assertIdent(name, what = "이름") {
  if (typeof name !== "string" || !IDENT.test(name))
    throw new Error(
      `${what}은 영문 소문자·숫자·밑줄로 시작하는 63자 이하 식별자여야 합니다. (${name ?? "비어 있음"})`,
    );
  return name;
}

export function tableRef(id) {
  const [schema, name] = String(id).split(".");
  if (!SCHEMAS.includes(schema) || !IDENT.test(name ?? ""))
    throw new Error(`올바르지 않은 데이터셋 ID입니다: ${id}`);
  return `${quoteIdent(schema)}.${quoteIdent(name)}`;
}

function toPlain(reader) {
  const types = reader.columnTypes().map(String);
  const names = reader.columnNames();
  const rows = reader.getRowObjectsJson().map((row) => {
    for (let i = 0; i < names.length; i++) {
      const value = row[names[i]];
      if (typeof value === "string" && NUMERIC.test(types[i])) {
        const number = Number(value);
        if (Number.isSafeInteger(number) || !Number.isInteger(number))
          row[names[i]] = number;
      }
    }
    return row;
  });
  return { columns: names.map((name, i) => ({ name, type: types[i] })), rows };
}

export async function openWarehouse(file = ":memory:") {
  const instance = await DuckDBInstance.create(file);
  const setup = await instance.connect();
  for (const schema of SCHEMAS)
    await setup.run(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
  setup.closeSync();

  async function withConnection(fn) {
    const connection = await instance.connect();
    try {
      return await fn(connection);
    } finally {
      connection.closeSync();
    }
  }
  const query = (sql, params) =>
    withConnection(async (c) => toPlain(await c.runAndReadAll(sql, params)));
  const run = (sql, params) => withConnection((c) => c.run(sql, params));

  async function tableInfo(id) {
    const [schema, name] = id.split(".");
    const { rows } = await query(
      `SELECT column_name AS name, data_type AS type, table_type
       FROM information_schema.columns JOIN information_schema.tables USING (table_schema, table_name)
       WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position`,
      [schema, name],
    );
    if (!rows.length) return null;
    const count = await query(`SELECT count(*)::BIGINT AS n FROM ${tableRef(id)}`);
    return {
      id,
      kind: rows[0].table_type === "VIEW" ? "view" : "table",
      columns: rows.map(({ name, type }) => ({ name, type })),
      rowCount: count.rows[0].n,
    };
  }

  // DuckDB's DROP VIEW IF EXISTS fails when a TABLE has that name (and vice versa).
  async function dropOtherKind(id, keep) {
    const info = await tableInfo(id);
    if (info && info.kind !== keep) await run(`DROP ${info.kind === "view" ? "VIEW" : "TABLE"} ${tableRef(id)}`);
  }

  async function writeTable(id, selectSql, mode = "replace", params) {
    const target = tableRef(id);
    if (mode === "append" && (await tableInfo(id))) {
      const max = await query(
        `SELECT coalesce(max(_tide_row), 0)::BIGINT AS m FROM ${target}`,
      );
      await run(
        `INSERT INTO ${target} BY NAME SELECT * REPLACE (_tide_row + ${max.rows[0].m} AS _tide_row) FROM (${selectSql})`,
        params,
      );
    } else {
      await dropOtherKind(id, "table");
      await run(`CREATE OR REPLACE TABLE ${target} AS ${selectSql}`, params);
    }
    return tableInfo(id);
  }

  const withMeta = (inner) =>
    `SELECT *, row_number() OVER () AS _tide_row, now() AS _tide_loaded_at FROM (${inner})`;

  async function loadRecords(id, records, mode) {
    if (!records.length) throw new Error("적재할 레코드가 0건입니다.");
    const dir = await mkdtemp(path.join(tmpdir(), "tide-load-"));
    const file = path.join(dir, "records.jsonl");
    try {
      await writeFile(
        file,
        records.map((row) => JSON.stringify(row)).join("\n"),
      );
      return await writeTable(
        id,
        withMeta(
          `SELECT * FROM read_json_auto(${quoteLiteral(file)}, format='newline_delimited', sample_size=-1)`,
        ),
        mode,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function loadFile(id, file, format, mode) {
    const reader = {
      csv: `read_csv_auto(${quoteLiteral(file)}, sample_size=-1)`,
      json: `read_json_auto(${quoteLiteral(file)}, sample_size=-1)`,
      jsonl: `read_json_auto(${quoteLiteral(file)}, format='newline_delimited', sample_size=-1)`,
      parquet: `read_parquet(${quoteLiteral(file)})`,
    }[format];
    if (!reader) throw new Error(`지원하지 않는 파일 형식입니다: ${format}`);
    return writeTable(id, withMeta(`SELECT * FROM ${reader}`), mode);
  }

  // source: {kind, connectionString} or {kind: "mysql", params} — MySQL's connection-string parser
  // has no quoting, so its credentials go through a temporary secret built from SQL literals.
  async function attach(c, { kind, connectionString, params }, alias) {
    if (!["postgres", "mysql", "sqlite"].includes(kind)) throw new Error(`지원하지 않는 데이터베이스입니다: ${kind}`);
    await c.run(`INSTALL ${kind}; LOAD ${kind};`);
    if (params) {
      const fields = Object.entries(params)
        .filter(([, value]) => value != null && value !== "")
        .map(([key, value]) => `${key.toUpperCase()} ${typeof value === "number" ? value : quoteLiteral(value)}`);
      await c.run(`CREATE TEMPORARY SECRET ${alias} (TYPE ${kind}, ${fields.join(", ")})`);
      try {
        await c.run(`ATTACH '' AS ${alias} (TYPE ${kind}, SECRET ${alias}, READ_ONLY)`);
      } finally {
        await c.run(`DROP TEMPORARY SECRET ${alias}`);
      }
    } else await c.run(`ATTACH ${quoteLiteral(connectionString)} AS ${alias} (TYPE ${kind}, READ_ONLY)`);
  }

  async function loadFromDatabase(id, source, mode) {
    const { kind, table, sql } = source;
    const alias = `src_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    return withConnection(async (c) => {
      await attach(c, source, alias);
      try {
        let inner;
        if (sql) {
          if (kind === "sqlite")
            throw new Error("SQLite 원천은 테이블 이름으로 읽어 주세요.");
          inner = `SELECT * FROM ${kind}_query(${quoteLiteral(alias)}, ${quoteLiteral(sql)})`;
        } else {
          const parts = String(table ?? "").split(".");
          if (!parts.length || parts.length > 2 || parts.some((p) => !/^[A-Za-z_][\w$]{0,127}$/.test(p)))
            throw new Error("원천 테이블 이름은 `table` 또는 `schema.table` 형식으로 입력하세요.");
          inner = `SELECT * FROM ${alias}.${parts.map(quoteIdent).join(".")}`;
        }
        const target = tableRef(id);
        if (mode === "append" && (await tableInfo(id))) {
          const max = toPlain(
            await c.runAndReadAll(`SELECT coalesce(max(_tide_row), 0)::BIGINT AS m FROM ${target}`),
          ).rows[0].m;
          await c.run(
            `INSERT INTO ${target} BY NAME SELECT * REPLACE (_tide_row + ${max} AS _tide_row) FROM (${withMeta(inner)})`,
          );
        } else {
          await dropOtherKind(id, "table");
          await c.run(`CREATE OR REPLACE TABLE ${target} AS ${withMeta(inner)}`);
        }
      } finally {
        await c.run(`DETACH ${alias}`);
      }
      return tableInfo(id);
    });
  }

  async function testDatabase(source) {
    const alias = `chk_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    return withConnection(async (c) => {
      await attach(c, source, alias);
      try {
        const tables = toPlain(
          await c.runAndReadAll(
            `SELECT schema_name || '.' || table_name AS name FROM duckdb_tables() WHERE database_name = ? AND schema_name NOT IN ('information_schema', 'pg_catalog', 'mysql', 'sys', 'performance_schema') ORDER BY 1 LIMIT 200`,
            [alias],
          ),
        );
        return tables.rows.map((row) => row.name);
      } finally {
        await c.run(`DETACH ${alias}`);
      }
    });
  }

  async function materialize(id, selectSql, materialized = "table") {
    const target = tableRef(id);
    const existing = await tableInfo(id);
    const kind = materialized === "view" ? "view" : "table";
    await transaction(async (tx) => {
      if (existing && existing.kind !== kind) await tx.run(`DROP ${existing.kind === "view" ? "VIEW" : "TABLE"} ${target}`);
      await tx.run(`CREATE OR REPLACE ${kind === "view" ? "VIEW" : "TABLE"} ${target} AS ${selectSql}`);
    });
    return tableInfo(id);
  }

  async function runTests(id, tests = []) {
    const target = tableRef(id);
    const results = [];
    for (const t of tests) {
      const columns = String(t.column ?? "")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);
      const cols = columns.map(quoteIdent).join(", ");
      let failing;
      let label;
      if (t.type === "not_null") {
        label = `not_null(${columns.join(", ")})`;
        failing = `SELECT * FROM ${target} WHERE ${columns.map((c) => `${quoteIdent(c)} IS NULL`).join(" OR ")}`;
      } else if (t.type === "unique") {
        label = `unique(${columns.join(", ")})`;
        failing = `SELECT ${cols}, count(*) AS duplicate_count FROM ${target} GROUP BY ALL HAVING count(*) > 1`;
      } else if (t.type === "accepted_values") {
        label = `accepted_values(${columns[0]})`;
        const values = (t.values ?? []).map((v) => quoteLiteral(v)).join(", ");
        failing = `SELECT ${cols} FROM ${target} WHERE ${quoteIdent(columns[0])}::VARCHAR NOT IN (${values || "NULL"})`;
      } else if (t.type === "min_rows") {
        label = `min_rows(${t.min})`;
        failing = `SELECT count(*) AS row_count FROM ${target} HAVING count(*) < ${Number(t.min)}`;
      } else throw new Error(`지원하지 않는 테스트입니다: ${t.type}`);
      const count = await query(`SELECT count(*)::BIGINT AS n FROM (${failing})`);
      const examples = count.rows[0].n
        ? (await query(`${failing} LIMIT 5`)).rows
        : [];
      results.push({
        test: label,
        status: count.rows[0].n ? "failed" : "passed",
        failures: count.rows[0].n,
        examples,
      });
    }
    return results;
  }

  async function assertSelectOnly(sql, { allowSchemas = QUERYABLE } = {}) {
    if (typeof sql !== "string" || !sql.trim() || sql.length > 20000)
      throw new Error("SQL을 1~20,000자로 입력하세요.");
    const { rows } = await query("SELECT json_serialize_sql(?::VARCHAR) AS ast", [sql]);
    const ast = JSON.parse(rows[0].ast);
    if (ast.error)
      throw new Error(
        /Only SELECT/.test(ast.error_message)
          ? "SELECT 또는 WITH 문 하나만 사용할 수 있습니다."
          : `SQL 구문 오류: ${ast.error_message}`,
      );
    if (ast.statements.length !== 1)
      throw new Error("SQL 문은 하나만 입력하세요. 세미콜론으로 여러 문장을 넣을 수 없습니다.");
    const tables = new Set();
    const SYSTEM_NAME = /^(pg_|duckdb_|sqlite_|information_schema)/i;
    // CTE names follow SQL scoping: a CTE body sees only the CTEs declared before it (plus itself when it is
    // recursive), and the main query sees all of them. Anything else unqualified would resolve to main.*,
    // system views or file replacement scans, so it is rejected.
    const walk = (node, scopes) => {
      if (Array.isArray(node)) return node.forEach((child) => walk(child, scopes));
      if (!node || typeof node !== "object") return;
      if (node.cte_map?.map?.length) {
        const declared = [];
        for (const entry of node.cte_map.map) {
          const name = String(entry.key).toLowerCase();
          if (SYSTEM_NAME.test(name)) throw new Error(`CTE 이름으로 시스템 이름을 쓸 수 없습니다: ${entry.key}`);
          const recursive = entry.value?.query_node?.type === "RECURSIVE_CTE_NODE";
          walk(entry.value, [...scopes, new Set(recursive ? [...declared, name] : declared)]);
          declared.push(name);
        }
        const rest = { ...node, cte_map: undefined };
        return walk(Object.values(rest), [...scopes, new Set(declared)]);
      }
      if (node.type === "TABLE_FUNCTION")
        throw new Error("파일·네트워크를 읽는 테이블 함수는 사용할 수 없습니다.");
      if (node.type === "SHOW_REF") throw new Error("SHOW·DESCRIBE 문은 사용할 수 없습니다. list_datasets로 구조를 확인하세요.");
      if (node.class === "FUNCTION" && DENIED_FUNCTIONS.test(node.function_name ?? ""))
        throw new Error(`사용할 수 없는 함수입니다: ${node.function_name}`);
      if (node.type === "BASE_TABLE") {
        const name = String(node.table_name ?? "");
        if (node.catalog_name) throw new Error("다른 데이터베이스는 조회할 수 없습니다.");
        if (/[/\\.:]/.test(name)) throw new Error(`파일이나 주소처럼 보이는 테이블 이름은 사용할 수 없습니다: ${name}`);
        if (!node.schema_name) {
          if (!SYSTEM_NAME.test(name) && scopes.some((frame) => frame.has(name.toLowerCase()))) return;
          throw new Error(`${name}: 스키마를 붙여 ${[...allowSchemas].join(", ")} 중 하나의 테이블을 조회하세요. 예: mart.product_latest`);
        }
        if (!allowSchemas.has(String(node.schema_name).toLowerCase()))
          throw new Error(
            `${node.schema_name}.${name}: ${[...allowSchemas].join(", ")} 스키마의 테이블만 조회할 수 있습니다. 예: mart.product_latest`,
          );
        tables.add(`${node.schema_name}.${name}`.toLowerCase());
      }
      for (const value of Object.values(node)) walk(value, scopes);
    };
    walk(ast.statements, []);
    return [...tables];
  }

  // User and agent SQL is interrupted after a timeout so one runaway query cannot pin the CPU.
  async function select(sql, { limit = 200, params, timeoutMs = Number(process.env.TIDE_QUERY_TIMEOUT_MS) || 30000 } = {}) {
    const tables = await assertSelectOnly(sql);
    const capped = Math.min(Math.max(1, Number(limit) || 200), 1000);
    return withConnection(async (c) => {
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        c.interrupt();
      }, timeoutMs);
      try {
        const result = toPlain(await c.runAndReadAll(`SELECT * FROM (${sql}) AS tide_query LIMIT ${capped}`, params));
        return { ...result, tables };
      } catch (error) {
        if (timedOut) throw new Error(`질의가 ${Math.round(timeoutMs / 1000)}초 안에 끝나지 않아 중단했습니다. 조건을 좁히거나 집계를 줄이세요.`);
        throw new Error(friendlySqlError(error));
      } finally {
        clearTimeout(timer);
      }
    });
  }

  // Runs fn({run, query}) on one connection inside BEGIN/COMMIT; any error rolls everything back.
  async function transaction(fn) {
    return withConnection(async (c) => {
      await c.run("BEGIN TRANSACTION");
      try {
        const result = await fn({
          run: (sql, params) => c.run(sql, params),
          query: async (sql, params) => toPlain(await c.runAndReadAll(sql, params)),
        });
        await c.run("COMMIT");
        return result;
      } catch (error) {
        await c.run("ROLLBACK");
        throw error;
      }
    });
  }

  // Swap a fully built and tested staging table into place in one transaction.
  async function publish(stagedId, id) {
    const [, name] = id.split(".");
    const existing = await tableInfo(id);
    await withConnection(async (c) => {
      await c.run("BEGIN TRANSACTION");
      try {
        if (existing) await c.run(`DROP ${existing.kind === "view" ? "VIEW" : "TABLE"} ${tableRef(id)}`);
        await c.run(`ALTER TABLE ${tableRef(stagedId)} RENAME TO ${quoteIdent(name)}`);
        await c.run("COMMIT");
      } catch (error) {
        await c.run("ROLLBACK");
        throw error;
      }
    });
    return tableInfo(id);
  }

  async function drop(id) {
    await dropOtherKind(id, null);
  }

  return {
    query,
    run,
    tableInfo,
    loadRecords,
    loadFile,
    loadFromDatabase,
    testDatabase,
    materialize,
    publish,
    transaction,
    runTests,
    assertSelectOnly,
    select,
    drop,
    close: () => instance.closeSync(),
  };
}
