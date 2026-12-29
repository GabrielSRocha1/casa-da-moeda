// Limite de uso e chaves de parceiro.
// Acesso anônimo: limite por IP. Com chave válida (cabeçalho x-api-key): limite próprio da chave.
// As chaves ficam guardadas só como SHA-256, no mesmo formato do Kiryat Scan: [{ "id": "...", "sha256": "...", "limit": 600 }].
// A chave nunca dá acesso a escrita nem a dado privado: a API inteira é só de leitura. Ela só muda o limite.
import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';

const HEX64 = /^[0-9a-f]{64}$/;

/** Lê e valida o arquivo de chaves. Lança se o formato estiver errado (melhor não subir do que subir sem limite certo). */
export function loadApiKeys(file) {
  // O erro do JSON.parse traz um trecho do arquivo: nunca deixá-lo chegar ao log.
  let raw;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (err) { throw new Error(err?.code === 'ENOENT' || err?.code === 'EACCES' ? `arquivo de chaves: não foi possível ler (${err.code})` : 'arquivo de chaves: não é JSON válido; o formato é [{"id":"...","sha256":"..."}]'); }
  if (!Array.isArray(raw)) throw new Error('arquivo de chaves: precisa ser uma lista, entre colchetes: [{"id":"...","sha256":"..."}]');
  const ids = new Set();
  return raw.map((k) => {
    if (!k || typeof k.id !== 'string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(k.id) || ids.has(k.id)) throw new Error('arquivo de chaves: id inválido ou repetido');
    if (typeof k.sha256 !== 'string' || !HEX64.test(k.sha256)) throw new Error(`arquivo de chaves: sha256 inválido (${k.id})`);
    if (k.limit !== undefined && (!Number.isInteger(k.limit) || k.limit < 1 || k.limit > 100_000)) throw new Error(`arquivo de chaves: limit inválido (${k.id})`);
    ids.add(k.id);
    return { id: k.id, hash: Buffer.from(k.sha256, 'hex'), limit: k.limit ?? null };
  });
}

/** @param {{ id: string, hash: Buffer, limit: number|null }[]} keys */
export function createKeyring(keys = []) {
  return {
    size: keys.length,
    /** Devolve a chave correspondente ou null. Compara todas, em tempo constante. */
    find(presented) {
      if (typeof presented !== 'string' || presented.length < 16 || presented.length > 200) return null;
      const h = createHash('sha256').update(presented).digest();
      let found = null;
      for (const k of keys) if (timingSafeEqual(h, k.hash)) found = k;
      return found ? { id: found.id, limit: found.limit } : null;
    },
  };
}

/**
 * Janela fixa por cliente. Memória limitada: com clientes demais, os vencidos saem primeiro e depois os mais antigos.
 * @param {{ windowMs?: number, maxClients?: number, clock?: () => Date }} o
 */
export function createLimiter(o = {}) {
  const windowMs = o.windowMs ?? 60_000, maxClients = o.maxClients ?? 20_000;
  const now = () => (o.clock ? o.clock() : new Date()).getTime();
  const seen = new Map();
  return {
    size: () => seen.size,
    /** Conta um pedido de `client`. { allowed, limit, remaining, resetSeconds } */
    hit(client, limit) {
      const t = now();
      let e = seen.get(client);
      if (!e || t >= e.resetAt) {
        if (!e && seen.size >= maxClients) {
          for (const [k, v] of seen) if (t >= v.resetAt) seen.delete(k);
          while (seen.size >= maxClients) seen.delete(seen.keys().next().value);
        }
        e = { count: 0, resetAt: t + windowMs };
        seen.delete(client); seen.set(client, e);
      }
      e.count++;
      return { allowed: e.count <= limit, limit, remaining: Math.max(0, limit - e.count), resetSeconds: Math.max(1, Math.ceil((e.resetAt - t) / 1000)) };
    },
  };
}

/**
 * IP do cliente. Atrás do proxy (Traefik) o endereço real é o ÚLTIMO de x-forwarded-for: os anteriores vêm do próprio
 * cliente e podem ser inventados. Sem proxy confiável o cabeçalho é ignorado.
 */
export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const last = String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim();
    if (last && last.length <= 64 && /^[0-9a-fA-F:.]+$/.test(last)) return last;
  }
  return req.socket?.remoteAddress ?? 'unknown';
}
