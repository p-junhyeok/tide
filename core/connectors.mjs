import { lookup } from "node:dns/promises";
import { lookup as dnsLookupCb } from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import path from "node:path";
import { sampleRecords } from "./samples.mjs";
import { runCrawler } from "./crawler.mjs";

export const SOURCE_KINDS = ["sample", "file", "http", "postgres", "mysql", "sqlite", "crawler"];
export const CONNECTION_TYPES = ["http", "postgres", "mysql"];
export const FILE_FORMATS = ["csv", "json", "jsonl", "parquet", "sqlite"];
const MAX_RESPONSE = 20 * 1024 * 1024;
const MAX_RECORDS = 200000;

const allowPrivate = () => process.env.TIDE_ALLOW_PRIVATE_NETWORK === "1";

function isPublicAddress(address) {
  const family = isIP(address);
  if (family === 4) {
    const [a, b] = address.split(".").map(Number);
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (family === 6) {
    const v = address.toLowerCase();
    return !["::", "fc", "fd", "fe8", "fe9", "fea", "feb", "ff", "64:ff9b:", "2002:"].some((p) => v.startsWith(p));
  }
  return false;
}

export async function assertFetchable(input) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error("올바른 HTTP API 주소를 입력하세요.");
  }
  if (url.username || url.password) throw new Error("URL에 사용자 이름과 비밀번호를 넣지 말고 연결의 인증 설정을 사용하세요.");
  if ([...url.searchParams.keys()].some((key) => /token|secret|password|authorization|api.?key/i.test(key)))
    throw new Error("URL에 비밀 정보를 넣지 마세요. 연결 관리에서 토큰을 등록하면 헤더로 전달합니다.");
  if (allowPrivate()) {
    if (!["https:", "http:"].includes(url.protocol)) throw new Error("HTTP 또는 HTTPS 주소만 지원합니다.");
    return url;
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (
    url.protocol !== "https:" || (url.port && url.port !== "443") ||
    hostname === "localhost" || /\.(localhost|local|internal)$/.test(hostname) ||
    !hostname.includes(".") || isIP(hostname)
  )
    throw new Error(
      "공개 DNS 이름의 HTTPS 주소만 지원합니다. 사내·로컬 API는 서버를 TIDE_ALLOW_PRIVATE_NETWORK=1로 실행해 허용하세요.",
    );
  const addresses = await lookup(hostname, { all: true });
  if (!addresses.length || addresses.some((item) => !isPublicAddress(item.address)))
    throw new Error("사설 네트워크 주소에는 연결할 수 없습니다. 필요하면 TIDE_ALLOW_PRIVATE_NETWORK=1로 허용하세요.");
  return url;
}

// The address check runs inside the socket's own DNS lookup, so the IP that was vetted is the IP that is
// connected to (no second resolution a rebinding domain could flip to 127.0.0.1).
function guardedLookup(hostname, options, callback) {
  dnsLookupCb(hostname, { all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!allowPrivate() && (!addresses.length || addresses.some((item) => !isPublicAddress(item.address))))
      return callback(Object.assign(new Error("사설 네트워크 주소에는 연결할 수 없습니다. 필요하면 TIDE_ALLOW_PRIVATE_NETWORK=1로 허용하세요."), { code: "EPRIVATE" }));
    if (options?.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

export function httpRequest(url, { headers = {}, timeoutMs = 15000, totalTimeoutMs = 60000, signal } = {}) {
  const target = new URL(url);
  const client = target.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    // `timeout` only fires on silence; a total deadline stops servers that trickle bytes forever.
    const deadline = setTimeout(
      () => request.destroy(Object.assign(new Error(`외부 응답이 ${totalTimeoutMs / 1000}초 안에 끝나지 않았습니다.`), { name: "TimeoutError" })),
      totalTimeoutMs,
    );
    const request = client.request(target, { method: "GET", headers, lookup: guardedLookup, timeout: timeoutMs, signal }, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400) {
        response.resume();
        return reject(new Error(`외부 API가 다른 주소로 이동시켰습니다(HTTP ${response.statusCode}). 리다이렉트는 따르지 않으니 최종 주소를 입력하세요.`));
      }
      if (Number(response.headers["content-length"] ?? 0) > MAX_RESPONSE) {
        response.destroy();
        return reject(new Error("외부 응답은 20MB 이하만 지원합니다."));
      }
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > MAX_RESPONSE) {
          response.destroy();
          reject(new Error("외부 응답은 20MB 이하만 지원합니다."));
        } else chunks.push(chunk);
      });
      response.on("end", () => {
        clearTimeout(deadline);
        resolve({ status: response.statusCode, body: Buffer.concat(chunks) });
      });
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(Object.assign(new Error(`외부 응답이 ${timeoutMs / 1000}초를 넘었습니다.`), { name: "TimeoutError" })));
    request.on("close", () => clearTimeout(deadline));
    request.on("error", (error) => reject(error.code === "EPRIVATE" || error.name === "TimeoutError" ? error : new Error(`외부 API에 연결하지 못했습니다: ${error.message}`)));
    request.end();
  });
}

function parseJson(buffer) {
  try {
    return JSON.parse(buffer.toString("utf8"));
  } catch {
    throw new Error("외부 API 응답이 올바른 JSON이 아닙니다.");
  }
}

export function pickRecords(payload, recordsPath) {
  let value = payload;
  if (recordsPath) {
    for (const key of String(recordsPath).split(".").filter(Boolean)) value = value?.[key];
  } else if (!Array.isArray(value)) value = value?.data ?? value?.items ?? value?.results;
  if (!Array.isArray(value))
    throw new Error(
      recordsPath
        ? `응답에서 '${recordsPath}' 경로의 배열을 찾지 못했습니다.`
        : "응답이 배열이 아닙니다. 레코드 배열 경로(예: data.items)를 지정하세요.",
    );
  return value.map((row) => (row && typeof row === "object" && !Array.isArray(row) ? row : { value: row }));
}

function authHeaders(connection, secret) {
  const headers = { Accept: "application/json" };
  if (!connection) return headers;
  if (connection.auth === "bearer" && secret?.token) headers.Authorization = `Bearer ${secret.token}`;
  if (connection.auth === "header" && secret?.token && connection.headerName) headers[connection.headerName] = secret.token;
  return headers;
}

// With a connection, the request must stay on the connection's origin so its token is never
// sent to another host.
export function resolveHttpUrl(config, connection) {
  const raw = String(config.url ?? "").trim();
  if (!connection?.url) return raw;
  const base = connection.url.endsWith("/") ? connection.url : `${connection.url}/`;
  const resolved = new URL(/^https?:\/\//i.test(raw) ? raw : raw.replace(/^\//, ""), base);
  if (resolved.origin !== new URL(base).origin)
    throw new Error(`연결 '${connection.name}'의 주소(${new URL(base).origin})와 다른 호스트로는 인증 정보를 보낼 수 없습니다. 경로만 입력하세요.`);
  return resolved.toString();
}

export async function fetchHttpRecords(config, connection, secret, log = () => {}, signal) {
  const base = resolveHttpUrl(config, connection);
  if (!base) throw new Error("HTTP API 주소를 입력하세요.");
  const headers = authHeaders(connection, secret);
  const pagination = config.pagination?.type === "page" ? config.pagination : null;
  const maxPages = pagination ? Math.min(Math.max(Number(pagination.maxPages) || 5, 1), 100) : 1;
  const records = [];
  for (let page = 0; page < maxPages; page++) {
    if (signal?.aborted) throw Object.assign(new Error("사용자가 실행을 취소했습니다."), { kind: "cancelled" });
    const url = await assertFetchable(base);
    if (pagination) url.searchParams.set(pagination.param || "page", String((Number(pagination.start) || 1) + page));
    const response = await httpRequest(url, { headers, signal });
    if (response.status < 200 || response.status >= 300) throw new Error(`외부 API가 HTTP ${response.status} 상태를 반환했습니다. (${url.pathname})`);
    const rows = pickRecords(parseJson(response.body), config.recordsPath);
    if (pagination) log(`페이지 ${url.searchParams.get(pagination.param || "page")}: ${rows.length}건`);
    if (!rows.length) break;
    records.push(...rows);
    if (records.length > MAX_RECORDS) throw new Error(`HTTP 원천은 최대 ${MAX_RECORDS.toLocaleString()}건까지 읽습니다.`);
  }
  return records;
}

const libpq = (value) => `'${String(value).replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;

export function databaseSource(connection, secret) {
  if (connection.type === "postgres")
    return {
      kind: "postgres",
      connectionString: [
        `host=${libpq(connection.host)}`,
        `port=${libpq(connection.port || 5432)}`,
        `dbname=${libpq(connection.database)}`,
        `user=${libpq(connection.user)}`,
        ...(secret?.password ? [`password=${libpq(secret.password)}`] : []),
        `sslmode=${libpq(connection.sslmode || "prefer")}`,
        "connect_timeout='10'",
      ].join(" "),
    };
  if (connection.type === "mysql")
    return {
      kind: "mysql",
      params: { host: connection.host, port: Number(connection.port || 3306), database: connection.database, user: connection.user, password: secret?.password },
    };
  throw new Error("데이터베이스 연결이 아닙니다.");
}

// Database drivers echo the connection string in errors; never let a password reach logs or the UI.
export function redactSecrets(message, secret) {
  let text = String(message).replace(/(password|passwd)=('(?:\\.|[^'])*'|\S+)/gi, "$1=***");
  for (const value of Object.values(secret ?? {})) if (value && value.length >= 3) text = text.split(value).join("***");
  return text;
}

export function describeOrigin(node, ctx) {
  const c = node.config ?? {};
  const connection = ctx.connections?.find((item) => item.id === c.connectionId);
  const crawler = ctx.crawlers?.find((item) => item.id === c.crawlerId);
  const upload = ctx.uploads?.find((item) => item.id === c.uploadId);
  switch (c.kind) {
    case "sample": return { kind: "sample", label: `샘플: ${c.sample}` };
    case "file": return { kind: "file", label: `파일: ${upload?.name ?? c.uploadId}` };
    case "sqlite": return { kind: "sqlite", label: `SQLite: ${upload?.name ?? c.uploadId} · ${c.sourceTable}` };
    case "http": return { kind: "http", label: `HTTP: ${resolveHttpUrl(c, connection)}` };
    case "postgres":
    case "mysql": return { kind: c.kind, label: `${c.kind === "postgres" ? "PostgreSQL" : "MySQL"}: ${connection?.name ?? "?"} · ${c.query ? "SQL 질의" : c.sourceTable}` };
    case "crawler": return { kind: "crawler", label: `크롤러: ${crawler?.name ?? c.crawlerId}${crawler ? ` v${crawler.version}` : ""}` };
    default: return { kind: c.kind, label: c.kind };
  }
}

// Loads one source node into raw.<table>. Returns {info, logs}.
export async function loadSource(node, ctx, log) {
  const c = node.config ?? {};
  const id = `raw.${c.table}`;
  const mode = c.mode === "append" ? "append" : "replace";
  const { warehouse } = ctx;
  const connection = ctx.connections?.find((item) => item.id === c.connectionId);
  const secret = connection ? ctx.secrets?.connections?.[connection.id] : undefined;
  if (c.kind === "sample") {
    const rows = sampleRecords(c.sample);
    log(`샘플 '${c.sample}' ${rows.length}건을 읽었습니다.`);
    return warehouse.loadRecords(id, rows, mode);
  }
  if (c.kind === "file" || c.kind === "sqlite") {
    const upload = ctx.uploads?.find((item) => item.id === c.uploadId);
    if (!upload) throw new Error("업로드한 파일을 찾을 수 없습니다. 파일을 다시 선택하세요.");
    const file = path.join(ctx.uploadsDir, upload.file);
    if (c.kind === "sqlite") {
      log(`SQLite 파일 '${upload.name}'의 ${c.sourceTable} 테이블을 읽습니다.`);
      return warehouse.loadFromDatabase(id, { kind: "sqlite", connectionString: file, table: c.sourceTable }, mode);
    }
    log(`파일 '${upload.name}' (${upload.format})을 읽습니다.`);
    return warehouse.loadFile(id, file, upload.format, mode);
  }
  if (c.kind === "http") {
    const rows = await fetchHttpRecords(c, connection, secret, log, ctx.signal);
    log(`HTTP 응답에서 ${rows.length}건을 읽었습니다.`);
    return warehouse.loadRecords(id, rows, mode);
  }
  if (c.kind === "postgres" || c.kind === "mysql") {
    if (!connection || connection.type !== c.kind) throw new Error("선택한 데이터베이스 연결을 찾을 수 없습니다.");
    log(`${connection.name}에서 ${c.query ? "SQL 질의 결과를" : `${c.sourceTable} 테이블을`} 읽습니다.`);
    try {
      return await warehouse.loadFromDatabase(
        id,
        { ...databaseSource(connection, secret), table: c.sourceTable, sql: c.query },
        mode,
      );
    } catch (error) {
      throw new Error(redactSecrets(error.message, secret));
    }
  }
  if (c.kind === "crawler") {
    const crawler = ctx.crawlers?.find((item) => item.id === c.crawlerId);
    if (!crawler) throw new Error("크롤러를 찾을 수 없습니다. 크롤러 화면에서 등록하세요.");
    log(`크롤러 '${crawler.name}' v${crawler.version}을 실행합니다.`);
    let result;
    try {
      result = await runCrawler({ code: crawler.code, params: c.params, timeoutSeconds: c.timeoutSeconds, signal: ctx.signal });
    } catch (error) {
      for (const line of error.logs ?? []) log(`[stderr] ${line}`);
      throw error;
    }
    for (const line of result.logs) log(`[stderr] ${line}`);
    try {
      if (result.kind === "file") {
        log(`결과 파일 ${path.basename(result.file)}을 적재합니다.`);
        return await warehouse.loadFile(id, result.file, result.format, mode);
      }
      log(`표준 출력에서 ${result.records.length}건을 읽었습니다.`);
      return await warehouse.loadRecords(id, result.records, mode);
    } finally {
      await result.cleanup();
    }
  }
  throw new Error(`지원하지 않는 원천 종류입니다: ${c.kind}`);
}
