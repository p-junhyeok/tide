import http from "node:http";
import { Readable } from "node:stream";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createApp, allowedHost } from "./app.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, ".data"));
const app = await createApp({ dataDir });

const tick = () => app.tick().catch((error) => console.error("예약 확인 실패:", error.message));
const schedulerTimer = setInterval(tick, 15000);
schedulerTimer.unref();
tick();

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};
const publicDir = path.join(root, "public");

async function serveStatic(url, method) {
  let requested;
  try {
    requested = decodeURIComponent(url.pathname);
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (requested.includes("\0")) return new Response("Bad request", { status: 400 });
  const file = path.resolve(publicDir, `.${requested === "/" ? "/index.html" : requested}`);
  if (file !== publicDir && !file.startsWith(`${publicDir}${path.sep}`)) return new Response("Forbidden", { status: 403 });
  try {
    const content = await readFile(file);
    return new Response(method === "HEAD" ? null : content, {
      headers: {
        "Content-Type": types[path.extname(file)] || "application/octet-stream",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "same-origin",
      },
    });
  } catch (error) {
    if (["ENOENT", "EISDIR"].includes(error.code)) return Response.json({ error: "파일을 찾을 수 없습니다." }, { status: 404 });
    throw error;
  }
}

const server = http.createServer(async (incoming, outgoing) => {
  try {
    const url = new URL(incoming.url, `http://${incoming.headers.host || "localhost"}`);
    const method = incoming.method || "GET";
    const request = new Request(url, {
      method,
      headers: incoming.headers,
      ...(!["GET", "HEAD"].includes(method) ? { body: Readable.toWeb(incoming), duplex: "half" } : {}),
    });
    let response = await app.handle(request);
    if (!response && !allowedHost(incoming.headers.host)) response = new Response("Misdirected request", { status: 421 });
    if (!response)
      response = ["GET", "HEAD"].includes(method) ? await serveStatic(url, method) : new Response("Method not allowed", { status: 405 });
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) Readable.fromWeb(response.body).pipe(outgoing);
    else outgoing.end();
  } catch (error) {
    console.error(error);
    if (!outgoing.headersSent) outgoing.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    outgoing.end(JSON.stringify({ error: "서버에서 요청을 처리하지 못했습니다." }));
  }
});

const port = Number(process.env.PORT || 4318);
const host = process.env.HOST || "127.0.0.1";
server.listen(port, host, () =>
  console.log(
    `Tide ${app.version}: http://${host === "0.0.0.0" ? "localhost" : host}:${port}\nMCP: http://${host === "0.0.0.0" ? "localhost" : host}:${port}/mcp\nWorkspace: ${dataDir}\nPython 크롤러: ${app.python ?? "사용 불가 (python3 없음)"}`,
  ),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    clearInterval(schedulerTimer);
    server.close(() => app.close().finally(() => process.exit(0)));
    setTimeout(() => {
      server.closeAllConnections();
      process.exit(0);
    }, 5000).unref();
  });
