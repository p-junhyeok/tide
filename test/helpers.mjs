import { createApp } from "../server/app.mjs";

export const silent = { warn() {}, log() {}, error() {} };

export async function testApp(options = {}) {
  return createApp({ retryDelayMs: 0, log: silent, ...options });
}

export function request(path, method = "GET", body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    if (typeof body === "string" || body instanceof Uint8Array) init.body = body;
    else {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
  }
  return new Request(`http://localhost:4318${path}`, init);
}

export async function call(app, path, method = "GET", body, headers) {
  const response = await app.handle(request(path, method, body, headers));
  const type = response.headers.get("content-type") ?? "";
  return { status: response.status, body: type.includes("json") ? await response.json() : await response.text() };
}

export async function runWorkflow(app, workflowId = "wf-commerce") {
  const { status, body } = await call(app, `/api/workflows/${workflowId}/run?wait=true`, "POST", {});
  if (status !== 200) throw new Error(`run failed: ${status} ${JSON.stringify(body)}`);
  return body;
}

export async function saveWorkflow(app, workflow) {
  return call(app, `/api/workflows/${workflow.id}`, "PUT", workflow);
}

export const node = (id, type, label, config, extra = {}) => ({ id, type, label, x: 0, y: 0, retries: 0, config, ...extra });
