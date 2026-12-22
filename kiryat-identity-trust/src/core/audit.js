// Trilha de auditoria encadeada por hash (append-only) + histórico de alterações por entidade.
import { canonicalize, sha256Hex } from './crypto.js';

const SECRET_KEY = /(secret|password|private|otp|apikey|api_key|authorization|seed|mnemonic)/i;

export function redact(value, depth = 0) {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) ? '[REDACTED]' : redact(v, depth + 1);
  return out;
}

export class AuditLog {
  constructor(store, clock) { this.store = store; this.clock = clock; }

  record({ actor, action, target = null, details = {}, ip = null, outcome = 'success' }) {
    const last = this.store.lastOfLog('audit');
    const entry = {
      seq: (last?.seq ?? 0) + 1,
      ts: new Date(this.clock()).toISOString(),
      actor: actor ?? 'system',
      action, target, outcome,
      ip,
      details: redact(details),
      prevHash: last?.hash ?? '0'.repeat(64),
    };
    entry.hash = sha256Hex(canonicalize(entry));
    this.store.append('audit', entry);
    return entry;
  }

  list({ limit = 100, action = null } = {}) {
    let all = this.store.readLog('audit');
    if (action) all = all.filter((e) => e.action === action);
    return all.slice(-limit).reverse();
  }

  /** Verifica integridade da cadeia. */
  verify() {
    const all = this.store.readLog('audit');
    let prev = '0'.repeat(64);
    for (const e of all) {
      const { hash, ...rest } = e;
      if (e.prevHash !== prev || sha256Hex(canonicalize(rest)) !== hash) return { valid: false, brokenAt: e.seq };
      prev = hash;
    }
    return { valid: true, entries: all.length };
  }
}

function diffObjects(before, after) {
  const changed = [];
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const k of keys) {
    if (JSON.stringify(before?.[k]) !== JSON.stringify(after?.[k])) changed.push(k);
  }
  return changed;
}

export class ChangeHistory {
  constructor(store, clock) { this.store = store; this.clock = clock; }

  record({ entity, id, action, actor, before = null, after = null, note = null }) {
    const entry = {
      ts: new Date(this.clock()).toISOString(),
      entity, id, action,
      actor: actor ?? 'system',
      changedFields: diffObjects(before, after),
      before: before ? redact(before) : null,
      after: after ? redact(after) : null,
      note,
    };
    this.store.append('changes', entry);
    return entry;
  }

  list(entity, id) {
    return this.store.readLog('changes')
      .filter((c) => c.entity === entity && c.id === id)
      .map(({ ts, action, actor, changedFields, note }) => ({ ts, action, actor, changedFields, note }));
  }
}
