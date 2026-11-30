import { rerender, store } from "../lib.js";

// Unsaved workflow edits live in ui.drafts (one clone per workflow) until PUT succeeds.
export const drafts = new Map();

export const saved = (id = store.ui.workflowId) => store.state.workflows.find((w) => w.id === id);
export const current = () => drafts.get(store.ui.workflowId) ?? saved();
export const isDirty = (id = store.ui.workflowId) => drafts.has(id);

export function editable() {
  const id = store.ui.workflowId;
  if (!drafts.has(id)) {
    drafts.set(id, structuredClone(saved(id)));
    rerender();
  }
  return drafts.get(id);
}

export const nodeById = (id, wf = current()) => wf?.nodes.find((n) => n.id === id);

export function outputOf(node) {
  if (node.type === "source") return `raw.${node.config?.table}`;
  if (node.type === "model") return `${node.config?.layer}.${node.config?.name}`;
  return null;
}

export function ancestors(wf, id, acc = new Set()) {
  for (const e of wf.edges) if (e.target === id && !acc.has(e.source)) ancestors(wf, e.source, acc.add(e.source));
  return acc;
}

export function descendants(wf, id, acc = new Set()) {
  for (const e of wf.edges) if (e.source === id && !acc.has(e.target)) descendants(wf, e.target, acc.add(e.target));
  return acc;
}

const REF = /\{\{\s*(ref|source)\(\s*['"]([^'"]+)['"]\s*\)\s*\}\}/g;
export const sqlDependencies = (sql) => [...String(sql ?? "").matchAll(REF)].map(([, fn, name]) => ({ fn, name }));

// Every table name / model name used anywhere in the workspace (drafts included).
export function takenNames() {
  const tables = new Set();
  const models = new Set();
  for (const w of store.state.workflows) {
    const wf = drafts.get(w.id) ?? w;
    for (const n of wf.nodes) {
      if (n.type === "source") tables.add(n.config.table);
      if (n.type === "model") models.add(n.config.name);
    }
  }
  return { tables, models };
}

export function uniqueName(base, taken) {
  if (!taken.has(base)) return base;
  let i = 2;
  while (taken.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

// Models produced by other workflows can be ref()'d without an edge.
export function externalModels(excludeId = store.ui.workflowId) {
  const out = [];
  for (const w of store.state.workflows)
    if (w.id !== excludeId) for (const n of w.nodes) if (n.type === "model") out.push({ name: n.config.name, id: outputOf(n), workflow: w.name });
  return out;
}

export function topoLayers(wf) {
  const depth = new Map();
  const visit = (id, seen = new Set()) => {
    if (depth.has(id)) return depth.get(id);
    if (seen.has(id)) return 0;
    seen.add(id);
    const parents = wf.edges.filter((e) => e.target === id).map((e) => e.source);
    const d = parents.length ? Math.max(...parents.map((p) => visit(p, seen))) + 1 : 0;
    depth.set(id, d);
    return d;
  };
  for (const n of wf.nodes) visit(n.id);
  return depth;
}

export function setPath(target, path, value) {
  const keys = path.split(".");
  let obj = target;
  for (let i = 0; i < keys.length - 1; i++) {
    obj[keys[i]] ??= /^\d+$/.test(keys[i + 1]) ? [] : {};
    obj = obj[keys[i]];
  }
  const last = keys.at(-1);
  if (value === undefined) delete obj[last];
  else obj[last] = value;
}

export function getPath(target, path) {
  return path.split(".").reduce((obj, key) => obj?.[key], target);
}
