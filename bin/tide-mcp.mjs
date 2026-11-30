#!/usr/bin/env node
// stdio ↔ HTTP bridge for MCP clients that only launch local commands.
// Usage: TIDE_URL=http://127.0.0.1:4318 node bin/tide-mcp.mjs
import { createInterface } from "node:readline";

const endpoint = `${(process.env.TIDE_URL || "http://127.0.0.1:4318").replace(/\/$/, "")}/mcp`;
const lines = createInterface({ input: process.stdin });
let pending = Promise.resolve();

lines.on("line", (line) => {
  if (!line.trim()) return;
  pending = pending.then(async () => {
    let id = null;
    try {
      id = JSON.parse(line).id ?? null;
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
        body: line,
        signal: AbortSignal.timeout(180000),
      });
      if (response.status === 202) return;
      process.stdout.write(`${JSON.stringify(await response.json())}\n`);
    } catch (error) {
      if (id !== null)
        process.stdout.write(
          `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: `Tide 서버(${endpoint})에 연결할 수 없습니다: ${error.message}` } })}\n`,
        );
    }
  });
});
lines.on("close", () => pending.finally(() => process.exit(0)));
