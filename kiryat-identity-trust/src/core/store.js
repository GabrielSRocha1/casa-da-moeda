// Armazenamento atrás de uma interface simples (coleções + logs append-only).
// Implementação padrão: memória com persistência atômica opcional em arquivo JSON.
// Para produção, implemente a mesma interface sobre PostgreSQL (ver docs/KIRYAT_TOKEN_IDENTITY_TRUST.md).
import fs from 'node:fs';
import path from 'node:path';

export class Store {
  #docs = {};
  #logs = {};
  #file;
  version = 0;

  constructor({ file = null } = {}) {
    this.#file = file;
    if (file && fs.existsSync(file)) {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.#docs = raw.docs ?? {};
      this.#logs = raw.logs ?? {};
    }
  }

  #persist() {
    this.version++;
    if (!this.#file) return;
    fs.mkdirSync(path.dirname(this.#file), { recursive: true });
    const tmp = this.#file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ docs: this.#docs, logs: this.#logs }), { mode: 0o600 });
    fs.renameSync(tmp, this.#file);
  }

  get(col, id) {
    const v = this.#docs[col]?.[id];
    return v === undefined ? null : structuredClone(v);
  }
  has(col, id) { return this.#docs[col]?.[id] !== undefined; }
  put(col, id, value) {
    (this.#docs[col] ??= {})[id] = structuredClone(value);
    this.#persist();
    return structuredClone(value);
  }
  remove(col, id) {
    if (this.#docs[col]) delete this.#docs[col][id];
    this.#persist();
  }
  list(col) { return Object.values(this.#docs[col] ?? {}).map((v) => structuredClone(v)); }
  count(col) { return Object.keys(this.#docs[col] ?? {}).length; }

  append(log, value) {
    (this.#logs[log] ??= []).push(structuredClone(value));
    this.#persist();
    return structuredClone(value);
  }
  readLog(log) { return (this.#logs[log] ?? []).map((v) => structuredClone(v)); }
  logLength(log) { return (this.#logs[log] ?? []).length; }
  lastOfLog(log) { const l = this.#logs[log]; return l?.length ? structuredClone(l[l.length - 1]) : null; }
}
