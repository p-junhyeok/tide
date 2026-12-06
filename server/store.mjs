import { readFile, writeFile, rename } from "node:fs/promises";

// In-memory state with serialized read-modify-write updates persisted atomically to disk.
export function createStore(initial, file) {
  let state = initial;
  let chain = Promise.resolve();
  const persist = async (value) => {
    if (!file) return;
    const temporary = `${file}.tmp`;
    await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
    await rename(temporary, file);
  };
  return {
    read: () => structuredClone(state),
    update(mutator) {
      const next = chain.then(async () => {
        const draft = structuredClone(state);
        const result = await mutator(draft);
        await persist(draft);
        state = draft;
        return result;
      });
      chain = next.catch(() => {});
      return next;
    },
  };
}

export async function readJsonFile(file, fallback) {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return fallback;
    throw new Error(`${file}을 읽을 수 없습니다: ${error.message}`);
  }
}

export function createSecrets(file) {
  let cache;
  let chain = Promise.resolve();
  return {
    async read() {
      cache ??= file ? await readJsonFile(file, { connections: {}, llm: {} }) : { connections: {}, llm: {} };
      return structuredClone(cache);
    },
    // Serialized like the state store so concurrent connection edits never drop each other's secrets.
    update(mutator) {
      const next = chain.then(async () => {
        const value = await this.read();
        mutator(value);
        if (file) {
          await writeFile(`${file}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 });
          await rename(`${file}.tmp`, file);
        }
        cache = value;
      });
      chain = next.catch(() => {});
      return next;
    },
  };
}
