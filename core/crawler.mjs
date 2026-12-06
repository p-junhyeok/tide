import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readdir, rm, stat, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const STDOUT_LIMIT = 20 * 1024 * 1024;
const STDERR_LIMIT = 1024 * 1024;
const OUTPUT_FILES = { "output.csv": "csv", "output.json": "json", "output.jsonl": "jsonl", "output.parquet": "parquet" };

// Crawler process groups are recorded on disk so a crashed server can kill them on its next start.
let pidDir = null;
export async function trackCrawlerPids(dir) {
  pidDir = dir;
  await mkdir(dir, { recursive: true });
  const killed = [];
  for (const name of await readdir(dir)) {
    const pid = Number(name);
    const marker = await readFile(path.join(dir, name), "utf8").catch(() => "");
    const command = spawnSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout.trim();
    // Only kill if the PID still runs main.py and its scratch folder still exists (PIDs get reused; the
    // folder is deleted when a crawler ends normally).
    const scratchExists = marker.includes("tide-crawler-") && (await stat(marker).then(() => true, () => false));
    if (pid && scratchExists && command.includes("main.py")) {
      try {
        process.kill(-pid, "SIGKILL");
        killed.push(pid);
      } catch {}
    }
    if (scratchExists) await rm(marker, { recursive: true, force: true });
    await rm(path.join(dir, name), { force: true });
  }
  return killed;
}

export function validateCrawler(input) {
  if (!input || typeof input !== "object") throw new Error("크롤러 정보가 필요합니다.");
  if (typeof input.name !== "string" || !input.name.trim() || input.name.length > 120)
    throw new Error("크롤러 이름을 1~120자로 입력하세요.");
  if (typeof input.code !== "string" || !input.code.trim() || input.code.length > 200000)
    throw new Error("Python 코드를 1~200,000자로 입력하세요.");
  if (input.description != null && (typeof input.description !== "string" || input.description.length > 1000))
    throw new Error("설명은 1,000자 이하로 입력하세요.");
  return { name: input.name.trim(), description: input.description?.trim() ?? "", code: input.code };
}

// Runs user-registered Python in a scratch directory with a scrubbed environment and a hard timeout.
// The process group is killed on timeout so child processes the crawler spawned do not linger.
export async function runCrawler({ code, params = {}, timeoutSeconds = 300, signal }) {
  const timeout = Math.min(Math.max(Number(timeoutSeconds) || 300, 1), 3600) * 1000;
  const dir = await mkdtemp(path.join(tmpdir(), "tide-crawler-"));
  const outputDir = path.join(dir, "out");
  try {
    await writeFile(path.join(dir, "main.py"), code);
    await mkdir(outputDir);
    const python = process.env.TIDE_PYTHON || "python3";
    const child = spawn(python, ["-u", "main.py"], {
      cwd: dir,
      detached: true,
      env: {
        PATH: process.env.PATH,
        HOME: dir,
        LANG: "C.UTF-8",
        PYTHONIOENCODING: "utf-8",
        TIDE_PARAMS: JSON.stringify(params ?? {}),
        TIDE_OUTPUT_DIR: outputDir,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = Buffer.alloc(0);
    let stderr = "";
    let overflow = null;
    child.stdout.on("data", (chunk) => {
      if (stdout.length + chunk.length > STDOUT_LIMIT) {
        overflow = "표준 출력이 20MB를 넘었습니다. 큰 결과는 TIDE_OUTPUT_DIR 파일로 쓰세요.";
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
        return;
      }
      stdout = Buffer.concat([stdout, chunk]);
    });
    child.stderr.on("data", (chunk) => {
      if (stderr.length < STDERR_LIMIT) stderr += chunk.toString("utf8").slice(0, STDERR_LIMIT - stderr.length);
    });
    const pidFile = pidDir && child.pid ? path.join(pidDir, String(child.pid)) : null;
    // Bookkeeping for crash cleanup must never fail the crawler itself.
    if (pidFile) await mkdir(pidDir, { recursive: true }).then(() => writeFile(pidFile, dir)).catch(() => {});
    let timedOut = false;
    let aborted = false;
    const kill = () => { try { process.kill(-child.pid, "SIGKILL"); } catch {} };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeout);
    const onAbort = () => {
      aborted = true;
      kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) onAbort();
    const exit = await new Promise((resolve) => {
      child.on("error", (error) => resolve({ error }));
      child.on("close", (code, signal) => resolve({ code, signal }));
    });
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    if (pidFile) await rm(pidFile, { force: true });
    const logs = stderr.split("\n").map((line) => line.trimEnd()).filter(Boolean).slice(-50);
    if (exit.error)
      throw Object.assign(
        new Error(exit.error.code === "ENOENT" ? `Python 실행 파일(${python})을 찾을 수 없습니다.` : exit.error.message),
        { logs },
      );
    if (aborted) throw Object.assign(new Error("사용자가 실행을 취소해 크롤러를 중지했습니다."), { logs, kind: "cancelled" });
    if (timedOut) throw Object.assign(new Error(`시간 초과: ${timeout / 1000}초 안에 끝나지 않아 중지했습니다.`), { logs, kind: "timeout" });
    if (overflow) throw Object.assign(new Error(overflow), { logs });
    if (exit.code !== 0)
      throw Object.assign(new Error(`크롤러가 종료 코드 ${exit.code ?? exit.signal}로 실패했습니다.${logs.length ? ` 마지막 오류: ${logs.at(-1)}` : ""}`), { logs, kind: "exit" });
    for (const name of await readdir(outputDir)) {
      if (OUTPUT_FILES[name] && (await stat(path.join(outputDir, name))).size > 0)
        return { kind: "file", file: path.join(outputDir, name), format: OUTPUT_FILES[name], logs, cleanup: () => rm(dir, { recursive: true, force: true }) };
    }
    const text = stdout.toString("utf8").trim();
    if (!text) throw Object.assign(new Error("크롤러 결과가 없습니다. 표준 출력에 JSON을 쓰거나 TIDE_OUTPUT_DIR에 output 파일을 만드세요."), { logs });
    let records;
    try {
      const parsed = JSON.parse(text);
      records = Array.isArray(parsed) ? parsed : parsed?.data;
    } catch {
      try {
        records = text.split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
      } catch {
        const offending = text.split("\n").find((line) => { try { JSON.parse(line); return false; } catch { return true; } }) ?? "";
        throw Object.assign(new Error(`표준 출력이 JSON 배열이나 JSON Lines 형식이 아닙니다. 첫 번째 JSON이 아닌 줄: "${offending.slice(0, 120)}". 로그는 표준 오류(print(..., file=sys.stderr))로 출력하세요.`), { logs });
      }
    }
    if (!Array.isArray(records) || records.some((row) => !row || typeof row !== "object" || Array.isArray(row)))
      throw Object.assign(new Error("크롤러 결과는 객체 배열이어야 합니다."), { logs });
    await rm(dir, { recursive: true, force: true });
    return { kind: "records", records, logs, cleanup: async () => {} };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}
