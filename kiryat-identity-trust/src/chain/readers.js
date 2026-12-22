// Leitores on-chain (somente leitura). Nunca movimentam ativos nem usam chaves privadas.
// Todos aceitam múltiplos endpoints RPC com fallback (regra: não depender de uma única fonte).
// STATUS: Solana (readToken/readBalance/metadados Metaplex) conferido contra a mainnet real em 2026-12-22 (scripts/smoke-live.js,
// docs/VERIFICACAO_AO_VIVO.md). EVM segue testado só com respostas simuladas.
import { err } from '../core/errors.js';
import { metaplexMetadataAddress, parseMetaplexMetadata } from './solana-pda.js';

async function rpcCall(fetchFn, urls, method, params, timeoutMs = 10000) {
  const errors = [];
  for (const url of urls) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), timeoutMs);
      const res = await fetchFn(url, {
        method: 'POST', headers: { 'content-type': 'application/json' }, signal: ctl.signal,
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      if (j.error) throw new Error(j.error.message ?? 'RPC error');
      return j.result;
    } catch (e) { errors.push(`${new URL(url).host}: ${e.message}`); }
  }
  throw err('RPC_UNAVAILABLE', 'Todos os endpoints RPC falharam.', 502, { errors });
}

// ---------------- EVM ----------------
const SEL = { name: '0x06fdde03', symbol: '0x95d89b41', decimals: '0x313ce567', totalSupply: '0x18160ddd', balanceOf: '0x70a08231',
  token0: '0x0dfe1681', token1: '0xd21220a7', getReserves: '0x0902f1ac' };

function decodeAbiString(hex) {
  const h = hex.replace(/^0x/, '');
  if (!h) return null;
  if (h.length === 64) { // bytes32 legado
    return Buffer.from(h, 'hex').toString('utf8').replace(/\0+$/, '');
  }
  const off = parseInt(h.slice(0, 64), 16) * 2;
  const len = parseInt(h.slice(off, off + 64), 16);
  return Buffer.from(h.slice(off + 64, off + 64 + len * 2), 'hex').toString('utf8');
}
const decodeUint = (hex) => BigInt(hex === '0x' ? '0x0' : hex).toString();

export class EvmReader {
  family = 'evm';
  /** @param rpcUrls { [networkId]: string[] } */
  constructor({ rpcUrls, fetchFn = globalThis.fetch }) { this.rpcUrls = rpcUrls; this.fetchFn = fetchFn; }
  #urls(network) {
    const u = this.rpcUrls[network];
    if (!u?.length) throw err('RPC_NOT_CONFIGURED', `Sem RPC configurado para "${network}".`, 501);
    return u;
  }
  #call(network, to, data) { return rpcCall(this.fetchFn, this.#urls(network), 'eth_call', [{ to, data }, 'latest']); }

  async readToken({ network, address }) {
    const urls = this.#urls(network);
    const code = await rpcCall(this.fetchFn, urls, 'eth_getCode', [address, 'latest']);
    if (!code || code === '0x') throw err('NOT_A_CONTRACT', 'Não há contrato neste endereço.', 404);
    const [decimals, name, symbol, supply, block] = await Promise.all([
      this.#call(network, address, SEL.decimals), this.#call(network, address, SEL.name).catch(() => null),
      this.#call(network, address, SEL.symbol).catch(() => null), this.#call(network, address, SEL.totalSupply),
      rpcCall(this.fetchFn, urls, 'eth_blockNumber', []),
    ]);
    return {
      standard: 'ERC-20',
      decimals: Number(decodeUint(decimals)),
      name: name ? decodeAbiString(name) : null,
      symbol: symbol ? decodeAbiString(symbol) : null,
      totalSupplyRaw: decodeUint(supply),
      authorities: {},
      metadata: null,
      observedAt: { block: Number(BigInt(block)) },
    };
  }

  /** Saldo ERC-20 de um titular (prova on-chain com bloco de referência). */
  async readBalance({ network, holder, token }) {
    const urls = this.#urls(network);
    const data = SEL.balanceOf + holder.toLowerCase().replace(/^0x/, '').padStart(64, '0');
    const [bal, block] = await Promise.all([this.#call(network, token, data), rpcCall(this.fetchFn, urls, 'eth_blockNumber', [])]);
    return { amountRaw: decodeUint(bal), block: Number(BigInt(block)) };
  }

  /** Reservas de um par Uniswap-V2-compatível. */
  async readV2Pool({ network, address }) {
    const [t0, t1, r] = await Promise.all([this.#call(network, address, SEL.token0), this.#call(network, address, SEL.token1), this.#call(network, address, SEL.getReserves)]);
    const h = r.replace(/^0x/, '');
    return {
      token0: '0x' + t0.slice(-40), token1: '0x' + t1.slice(-40),
      reserve0Raw: BigInt('0x' + h.slice(0, 64)).toString(), reserve1Raw: BigInt('0x' + h.slice(64, 128)).toString(),
    };
  }
}

// ---------------- Solana ----------------
export const SOLANA_PROGRAMS = {
  token: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  token2022: 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb',
};

export class SolanaReader {
  family = 'solana';
  /** @param dasUrl endpoint opcional com a Digital Asset Standard API (para metadados Metaplex) */
  constructor({ rpcUrls, dasUrl = null, fetchFn = globalThis.fetch }) { this.rpcUrls = rpcUrls; this.dasUrl = dasUrl; this.fetchFn = fetchFn; }
  #urls(network) {
    const u = this.rpcUrls[network];
    if (!u?.length) throw err('RPC_NOT_CONFIGURED', `Sem RPC configurado para "${network}".`, 501);
    return u;
  }

  async readToken({ network, address }) {
    const res = await rpcCall(this.fetchFn, this.#urls(network), 'getAccountInfo', [address, { encoding: 'jsonParsed' }]);
    const v = res?.value;
    if (!v) throw err('MINT_NOT_FOUND', 'Conta mint não encontrada.', 404);
    const standard = v.owner === SOLANA_PROGRAMS.token ? 'SPL Token' : v.owner === SOLANA_PROGRAMS.token2022 ? 'Token-2022' : null;
    if (!standard || v.data?.parsed?.type !== 'mint') throw err('NOT_A_MINT', 'A conta não é um mint SPL/Token-2022.', 400);
    const info = v.data.parsed.info;
    let metadata = null;
    const ext = (info.extensions ?? []).find((e) => e.extension === 'tokenMetadata');
    if (ext) {
      const s = ext.state;
      metadata = { source: 'token2022_extension', name: s.name, symbol: s.symbol, uri: s.uri, updateAuthority: s.updateAuthority ?? null };
    } else if (this.dasUrl) {
      try { metadata = await this.#readDas(address); } catch { metadata = null; }
    }
    // Sem extensão e sem DAS: lê a conta de metadados Metaplex direto do RPC (endereço derivado do mint).
    if (!metadata) { try { metadata = await this.#readMetaplexAccount(network, address); } catch { metadata = null; } }
    return {
      standard,
      decimals: info.decimals,
      name: metadata?.name ?? null,
      symbol: metadata?.symbol ?? null,
      totalSupplyRaw: String(info.supply),
      authorities: { mintAuthority: info.mintAuthority ?? null, freezeAuthority: info.freezeAuthority ?? null, updateAuthority: metadata?.updateAuthority ?? null },
      metadata,
      observedAt: { slot: res.context?.slot ?? null },
    };
  }

  async #readMetaplexAccount(network, mint) {
    const pda = metaplexMetadataAddress(mint);
    if (!pda) return null;
    const res = await rpcCall(this.fetchFn, this.#urls(network), 'getAccountInfo', [pda, { encoding: 'base64' }]);
    const data = res?.value?.data;
    if (!Array.isArray(data) || data[1] !== 'base64') return null;
    const m = parseMetaplexMetadata(Buffer.from(data[0], 'base64'), mint);
    return m ? { source: 'metaplex_account', account: pda, name: m.name, symbol: m.symbol, uri: m.uri, updateAuthority: m.updateAuthority, mutable: m.isMutable } : null;
  }

  async #readDas(mint) {
    const res = await this.fetchFn(this.dasUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getAsset', params: { id: mint } }),
    });
    const j = (await res.json()).result;
    if (!j?.content) return null;
    return {
      source: 'metaplex_das', name: j.content.metadata?.name, symbol: j.content.metadata?.symbol, uri: j.content.json_uri,
      updateAuthority: (j.authorities ?? []).find((a) => (a.scopes ?? []).includes('full'))?.address ?? null,
      mutable: j.mutable ?? null,
    };
  }

  /** Conta crua no nível FINALIZED (dono, executável, bytes). null se não existir. Base das provas por PDA e multisig. */
  async readAccountRaw({ network, address, dataLength = null }) {
    const opts = { encoding: 'base64', commitment: 'finalized', ...(dataLength ? { dataSlice: { offset: 0, length: dataLength } } : {}) };
    const res = await rpcCall(this.fetchFn, this.#urls(network), 'getAccountInfo', [address, opts]);
    const v = res?.value;
    if (!v) return null;
    return { owner: v.owner, executable: !!v.executable, lamports: v.lamports, data: Buffer.from(v.data?.[0] ?? '', 'base64'), slot: res.context?.slot ?? null };
  }

  /** Transação FINALIZADA (null se não existir ou ainda não estiver finalizada). */
  async readTransaction({ network, signature }) {
    const r = await rpcCall(this.fetchFn, this.#urls(network), 'getTransaction', [signature, { encoding: 'jsonParsed', commitment: 'finalized', maxSupportedTransactionVersion: 0 }]);
    if (!r) return null;
    const keys = (r.transaction?.message?.accountKeys ?? []).map((k) => (typeof k === 'string' ? { pubkey: k, signer: false, writable: false } : { pubkey: k.pubkey, signer: !!k.signer, writable: !!k.writable }));
    return { slot: r.slot ?? null, blockTime: r.blockTime ? new Date(r.blockTime * 1000).toISOString() : null, err: r.meta?.err ?? null, accountKeys: keys };
  }

  /** Soma os saldos de um titular para um mint (prova on-chain com slot de referência). */
  async readBalance({ network, holder, token }) {
    const r = await rpcCall(this.fetchFn, this.#urls(network), 'getTokenAccountsByOwner', [holder, { mint: token }, { encoding: 'jsonParsed' }]);
    let total = 0n;
    for (const a of r.value ?? []) total += BigInt(a.account.data.parsed.info.tokenAmount.amount);
    return { amountRaw: total.toString(), slot: r.context?.slot ?? null };
  }
}

export function createChainReaders({ rpcUrls = {}, dasUrl = null, fetchFn = globalThis.fetch } = {}) {
  return { evm: new EvmReader({ rpcUrls, fetchFn }), solana: new SolanaReader({ rpcUrls, dasUrl, fetchFn }) };
}
