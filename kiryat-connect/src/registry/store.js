// Registro local de tokens. Guarda o que a descoberta leu na rede e o que o Ident disse sobre cada token.
// Regras: token nunca é apagado (se sumir da rede fica marcado como ausente); a gravação é atômica; o arquivo não
// contém segredo nenhum. Chamar `apply` duas vezes com a mesma leitura dá o mesmo resultado (idempotente).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const SCHEMA = 'kiryat.connect.registry/1';

/** @param {{ file?: string|null, clock?: () => Date }} o  Sem `file` o registro vive só na memória (testes). */
export function createStore(o = {}) {
  const now = () => (o.clock ? o.clock() : new Date()).toISOString();
  let state = { schema: SCHEMA, updatedAt: null, lastScan: null, tokens: {} };
  const events = [];

  if (o.file) {
    try {
      const loaded = JSON.parse(readFileSync(o.file, 'utf8'));
      if (loaded?.schema === SCHEMA && loaded.tokens && typeof loaded.tokens === 'object') state = loaded;
    } catch (err) { if (err.code !== 'ENOENT') throw new Error('registro local ilegível: ' + err.code); }
  }
  const save = () => {
    if (!o.file) return;
    mkdirSync(path.dirname(o.file), { recursive: true });
    const tmp = o.file + '.tmp';
    writeFileSync(tmp, JSON.stringify(state, null, 1));
    renameSync(tmp, o.file);
  };

  return {
    /** Aplica uma varredura. Devolve o que mudou: tokens novos, que voltaram e que sumiram. */
    apply(scan) {
      const at = now(), seen = new Set(), added = [], returned = [], missing = [];
      for (const t of scan.tokens) {
        seen.add(t.mint);
        const old = state.tokens[t.mint];
        if (!old) added.push(t.mint); else if (old.presence !== 'present') returned.push(t.mint);
        state.tokens[t.mint] = {
          ...t, presence: 'present', firstSeenAt: old?.firstSeenAt ?? at, firstSeenSlot: old?.firstSeenSlot ?? scan.slot,
          lastSeenAt: at, lastSeenSlot: scan.slot, identity: old?.identity ?? null,
        };
      }
      for (const [mint, t] of Object.entries(state.tokens)) {
        if (!seen.has(mint) && t.presence === 'present') { t.presence = 'missing'; t.missingSince = at; missing.push(mint); }
      }
      state.lastScan = { at, slot: scan.slot, found: scan.tokens.length, rejected: scan.rejected.length, rejectedDetail: scan.rejected.slice(0, 50) };
      state.updatedAt = at;
      for (const [type, list] of [['token_added', added], ['token_returned', returned], ['token_missing', missing]]) for (const mint of list) events.push({ at, type, mint });
      if (events.length > 500) events.splice(0, events.length - 500);
      save();
      return { added, returned, missing };
    },
    /** Grava o que o Ident respondeu sobre um token (ou que não respondeu). */
    setIdentity(mint, identity) {
      const t = state.tokens[mint];
      if (!t) return;
      t.identity = identity; state.updatedAt = now(); save();
    },
    get: (mint) => state.tokens[mint] ?? null,
    list: () => Object.values(state.tokens).sort((a, b) => a.mint.localeCompare(b.mint)),
    lastScan: () => state.lastScan,
    updatedAt: () => state.updatedAt,
    events: () => events.slice(-100),
  };
}
