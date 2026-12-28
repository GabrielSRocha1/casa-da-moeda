// Leitor de uma fonte interna (Kiryat Scan ou Kiryat Ident) pela API PÚBLICA dela. Só GET, sem credencial.
// Guarda a última resposta por pouco tempo; com a fonte fora, devolve a última marcada como antiga, e depois nada.
// O caminho pedido é sempre montado pelo serviço a partir de um mint já validado: nada do cliente vira URL.

/**
 * @param {{ name: string, baseUrl: string, fetch?: typeof fetch, ttlMs?: number, staleMs?: number, timeoutMs?: number,
 *           maxBytes?: number, maxEntries?: number, clock?: () => Date }} o
 */
export function createUpstream(o) {
  const base = new URL(o.baseUrl);
  const local = base.hostname === '127.0.0.1' || base.hostname === 'localhost';
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && local)) throw new Error(`${o.name}: a fonte deve usar https`);
  if (base.username || base.password) throw new Error(`${o.name}: a URL não pode conter credenciais`);
  const doFetch = o.fetch ?? fetch, ttlMs = o.ttlMs ?? 15_000, staleMs = o.staleMs ?? 10 * 60_000, timeoutMs = o.timeoutMs ?? 8_000;
  const maxBytes = o.maxBytes ?? 2_000_000, maxEntries = o.maxEntries ?? 500;
  const now = () => (o.clock ? o.clock() : new Date());
  const cache = new Map(), inflight = new Map();
  const health = { ok: 0, failed: 0, lastOkAt: null, lastError: null };

  async function fetchOnce(path) {
    const res = await doFetch(base.origin + path, { method: 'GET', headers: { accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    // 404 é resposta válida ("não tenho esse token"); o resto é falha da fonte
    if (res.status !== 200 && res.status !== 404) throw Object.assign(new Error('http'), { code: `${o.name.toUpperCase()}_HTTP_${res.status}` });
    const text = await res.text();
    if (text.length > maxBytes) throw Object.assign(new Error('size'), { code: `${o.name.toUpperCase()}_RESPONSE_TOO_LARGE` });
    let body;
    try { body = JSON.parse(text); } catch { throw Object.assign(new Error('json'), { code: `${o.name.toUpperCase()}_INVALID_RESPONSE` }); }
    return { status: res.status, body };
  }

  /** { state: 'ok'|'stale'|'unavailable', status, body, asOf, reason } — nunca lança. */
  async function get(path) {
    const hit = cache.get(path), age = hit ? now().getTime() - hit.at : Infinity;
    if (hit && age < ttlMs) return { state: 'ok', status: hit.status, body: hit.body, asOf: hit.asOf };
    let p = inflight.get(path);
    if (!p) { p = fetchOnce(path).finally(() => inflight.delete(path)); inflight.set(path, p); }
    try {
      const r = await p, at = now();
      cache.delete(path); cache.set(path, { ...r, at: at.getTime(), asOf: at.toISOString() });
      if (cache.size > maxEntries) cache.delete(cache.keys().next().value);
      health.ok++; health.lastOkAt = at.toISOString();
      return { state: 'ok', status: r.status, body: r.body, asOf: at.toISOString() };
    } catch (err) {
      const reason = err?.code ?? (err?.name === 'TimeoutError' ? `${o.name.toUpperCase()}_TIMEOUT` : `${o.name.toUpperCase()}_UNREACHABLE`);
      health.failed++; health.lastError = { at: now().toISOString(), code: reason };
      if (hit && age < staleMs) return { state: 'stale', status: hit.status, body: hit.body, asOf: hit.asOf, reason };
      return { state: 'unavailable', status: null, body: null, asOf: null, reason };
    }
  }

  return { name: o.name, get, health: () => ({ name: o.name, ...health }) };
}
