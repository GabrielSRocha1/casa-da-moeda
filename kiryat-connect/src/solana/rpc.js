// Cliente JSON-RPC da Solana, só com chamadas de LEITURA. Vários endpoints, em ordem: o próximo só é usado se o
// anterior falhar. A URL e a chave nunca aparecem em erro, log ou resposta (só o nome dado ao endpoint).
import { encodeBase58 } from './keys.js';

const READ_METHODS = new Set(['getProgramAccounts', 'getMultipleAccounts', 'getSlot', 'getGenesisHash']);

export class RpcError extends Error {
  constructor(code, detail) { super(code); this.code = code; this.detail = detail; }
}

/**
 * @param {{ endpoints: { name: string, url: string, headers?: Record<string,string> }[], timeoutMs?: number, fetch?: typeof fetch }} o
 */
export function createRpc(o) {
  if (!o.endpoints?.length) throw new Error('nenhum endpoint RPC configurado');
  const doFetch = o.fetch ?? fetch, timeoutMs = o.timeoutMs ?? 20_000;
  let id = 0;
  const health = new Map(o.endpoints.map((e) => [e.name, { ok: 0, failed: 0, lastOkAt: null, lastError: null }]));

  async function call(method, params) {
    if (!READ_METHODS.has(method)) throw new RpcError('METHOD_NOT_ALLOWED', method); // defesa: este serviço não envia transação
    let last = 'RPC_UNAVAILABLE';
    for (const e of o.endpoints) {
      const h = health.get(e.name);
      try {
        const res = await doFetch(e.url, {
          method: 'POST', headers: { 'content-type': 'application/json', ...(e.headers ?? {}) },
          body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }), signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new RpcError(res.status === 429 ? 'RPC_RATE_LIMITED' : 'RPC_HTTP_ERROR', String(res.status));
        const body = await res.json();
        if (body.error) throw new RpcError('RPC_ERROR', String(body.error.code ?? ''));
        h.ok++; h.lastOkAt = new Date().toISOString();
        return body.result;
      } catch (err) {
        last = err instanceof RpcError ? err.code : err?.name === 'TimeoutError' ? 'RPC_TIMEOUT' : 'RPC_UNAVAILABLE';
        h.failed++; h.lastError = { at: new Date().toISOString(), code: last };
      }
    }
    throw new RpcError(last);
  }

  const decode = (a) => (a ? { owner: a.owner, data: new Uint8Array(Buffer.from(a.data[0], 'base64')) } : null);

  return {
    /** Contas de um programa cujo começo é `prefix` (o discriminador). Devolve endereço, dono e dados. */
    async programAccounts(programId, prefix) {
      const r = await call('getProgramAccounts', [programId, { encoding: 'base64', commitment: 'finalized', filters: [{ memcmp: { offset: 0, bytes: encodeBase58(prefix) } }] }]);
      return r.map((x) => ({ address: x.pubkey, ...decode(x.account) }));
    },
    /** Várias contas no MESMO slot. `null` = conta inexistente. */
    async accounts(addresses) {
      const out = []; let slot = 0;
      for (let i = 0; i < addresses.length; i += 100) {
        const r = await call('getMultipleAccounts', [addresses.slice(i, i + 100), { encoding: 'base64', commitment: 'finalized' }]);
        slot = r.context.slot; out.push(...r.value.map(decode));
      }
      return { slot, accounts: out };
    },
    slot: () => call('getSlot', [{ commitment: 'finalized' }]),
    genesisHash: () => call('getGenesisHash', []),
    health: () => o.endpoints.map((e) => ({ name: e.name, ...health.get(e.name) })),
  };
}
