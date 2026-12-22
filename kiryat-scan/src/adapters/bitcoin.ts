import { ChainIntelError } from '../model/errors.ts';
import type { Balance, Block, BlockRef, FeeEstimate, Finality, NetworkDescriptor, Page, PageQuery, Transaction, TransactionSummary, Transfer, TransferQuery, UtxoIo, Wallet, AssetRef, AssetQuery } from '../model/types.ts';
import { amountFromDecimal, amountFromRaw, formatUnits } from '../model/amount.ts';
import { JsonRpcClient, RpcError, type EndpointPool } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, toInt, strictObj } from '../util/json.ts';
import { tsFromSeconds } from '../util/time.ts';
import { cursorDecode, cursorEncode, getJson, nativeRef, notFound } from './shared.ts';

export interface BitcoinOptions {
  /** 'esplora' (Blockstream/mempool.space/electrs REST) ou 'core' (Bitcoin Core JSON-RPC). Padrão: esplora. */
  backend?: 'esplora' | 'core';
}

const BTC = 8;
const sats = (x: unknown) => amountFromRaw(BigInt(str(x) ?? '0'), BTC);
const btcDec = (x: unknown) => amountFromDecimal(x as never, BTC);

function finalityFor(conf: number | null, rec: number | null): Finality {
  if (conf === null) return 'unknown';
  if (conf <= 0) return 'pending';
  return rec !== null && conf >= rec ? 'finalized' : 'confirmed';
}

/** Fábrica: escolhe o backend conforme `options.backend`. */
export function bitcoinFactory(d: NetworkDescriptor, ctx: AdapterContext): ChainAdapter {
  const b = (ctx.options as BitcoinOptions).backend ?? 'esplora';
  if (b === 'esplora') return new BitcoinEsploraAdapter(d, ctx);
  if (b === 'core') return new BitcoinCoreAdapter(d, ctx);
  throw new ChainIntelError('invalid_input', `unknown bitcoin backend: ${String(b)}`, { network: d.networkId });
}

const utxoAsset = (d: NetworkDescriptor): AssetRef => nativeRef(d);

// ═══════════════ Esplora ═══════════════
export class BitcoinEsploraAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  /** 'live': validado contra Esplora REAL (blockstream.info) da mainnet em 2026-12-22 (scripts/smoke-live.ts; evidência em docs/VERIFICACAO_AO_VIVO.md). */
  readonly verification = 'live' as const;
  private readonly pool: EndpointPool;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.pool = ctx.pool;
    const noToken = 'Bitcoin has a single asset (BTC); Runes/BRC-20/Ordinals are meta-protocols that need a dedicated indexer';
    const hist = S;
    this.capabilities = matrix({
      block: S, transaction: S, wallet: S, balance: P('confirmed balance (funded - spent outputs); unconfirmed delta is in breakdown.mempool'),
      tokenBalances: U(noToken), token: U(noToken), contract: U('Bitcoin Script has no contract accounts to query'),
      transfers: P('UTXO outputs per transaction (no single sender); by-address queries cover the latest page of its history', 'none'),
      nft: U(noToken), events: U('Bitcoin has no event log'), fees: S, history: hist, monitoring: monitoringFrom(S, hist),
    });
  }
  private get<T = unknown>(path: string, what: string, q?: Record<string, string | number | undefined>): Promise<T> {
    return getJson(this.pool, this.descriptor, path, q, what) as Promise<T>;
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const g = asObj(asArr(await this.get('/blocks/0', 'genesis block'))[0]);
    const actual = str(g.id);
    return { ok: expected === null || expected === actual, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    const n = asObj(asArr(await this.get('/blocks', 'tip'))[0]).height;
    if (str(n) === null) throw new ChainIntelError('data_inconsistent', 'missing tip height', { network: this.descriptor.networkId });
    return str(n)!;
  }
  private async tip(): Promise<number> {
    return Number(await this.getLatestBlockNumber());
  }
  private blockOf(o: any, tip: number | null): Block {
    const h = toInt(o.height);
    const conf = h !== null && tip !== null ? tip - h + 1 : null;
    return {
      network: this.descriptor.networkId, number: str(o.height), hash: str(o.id), parentHash: str(o.previousblockhash), timestamp: o.timestamp !== undefined ? tsFromSeconds(str(o.timestamp)!) : null,
      transactionCount: toInt(o.tx_count), transactionHashes: null, finality: finalityFor(conf, this.descriptor.finality.recommendedConfirmations), native: o,
    };
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    const tip = await this.tip();
    let o: any;
    if (ref === 'latest' || ref === 'finalized') {
      const n = ref === 'latest' ? tip : tip - (this.descriptor.finality.recommendedConfirmations ?? 1) + 1;
      o = asObj(asArr(await this.get(`/blocks/${n}`, 'block'))[0]);
    } else if ('number' in ref) {
      if (BigInt(ref.number) > BigInt(tip)) throw notFound(this.descriptor, 'block');
      o = asObj(asArr(await this.get(`/blocks/${ref.number}`, 'block'))[0]);
      if (str(o.height) !== BigInt(ref.number).toString()) throw notFound(this.descriptor, 'block');
    } else o = strictObj(await this.get(`/block/${ref.hash}`, 'block'));
    if (!o.id) throw notFound(this.descriptor, 'block');
    const blk = this.blockOf(o, tip);
    const ids = asArr(await this.get(`/block/${blk.hash}/txids`, 'block transactions')).map(String);
    return { ...blk, transactionHashes: ids, transactionCount: ids.length };
  }
  private io(v: any, i: number, isVin: boolean): UtxoIo {
    const o = isVin ? asObj(v.prevout) : v;
    const coinbase = isVin && v.is_coinbase === true;
    return {
      index: i, address: str(o.scriptpubkey_address), asset: utxoAsset(this.descriptor), amount: coinbase || o.value === undefined ? null : sats(o.value),
      ...(isVin && !coinbase ? { ref: { txHash: String(v.txid), index: toInt(v.vout) ?? 0 } } : {}),
    };
  }
  private txOf(t: any, tip: number | null): Transaction {
    const st = asObj(t.status);
    const confirmed = st.confirmed === true;
    const h = confirmed ? toInt(st.block_height) : null;
    const conf = confirmed && h !== null && tip !== null ? tip - h + 1 : confirmed ? null : 0;
    const vin = asArr(t.vin);
    const vout = asArr(t.vout);
    const total = vout.reduce((s: bigint, o: any) => s + BigInt(str(o.value) ?? '0'), 0n);
    const first = asObj(asObj(vin[0]).prevout);
    return {
      network: this.descriptor.networkId, hash: String(t.txid), status: confirmed ? 'success' : 'pending', nativeStatus: confirmed ? 'confirmed' : 'mempool', finality: finalityFor(conf, this.descriptor.finality.recommendedConfirmations),
      block: confirmed ? { number: str(st.block_height), hash: str(st.block_hash) } : null, index: null, timestamp: confirmed && st.block_time !== undefined ? tsFromSeconds(str(st.block_time)!) : null,
      from: vin.length === 1 ? str(first.scriptpubkey_address) : null, to: vout.length === 1 ? str(asObj(vout[0]).scriptpubkey_address) : null, value: amountFromRaw(total, BTC),
      fee: t.fee !== undefined ? sats(t.fee) : null, inputs: vin.map((v, i) => this.io(v, i, true)), outputs: vout.map((v, i) => this.io(v, i, false)), kind: 'utxo', native: t,
    };
  }
  async getTransaction(hash: string): Promise<Transaction> {
    const [t, tip] = await Promise.all([this.get<any>(`/tx/${hash}`, 'transaction'), this.tip()]);
    return this.txOf(asObj(t), tip);
  }
  async getWallet(address: string): Promise<Wallet> {
    const o = strictObj(await this.get(`/address/${address}`, 'address'));
    const c = asObj(o.chain_stats);
    const m = asObj(o.mempool_stats);
    const bal = BigInt(str(c.funded_txo_sum) ?? '0') - BigInt(str(c.spent_txo_sum) ?? '0');
    return {
      network: this.descriptor.networkId, address, exists: (toInt(c.tx_count) ?? 0) + (toInt(m.tx_count) ?? 0) > 0, isContract: false, nativeBalance: amountFromRaw(bal, BTC), sequence: null, native: o,
    };
  }
  async getBalance(address: string, _a: AssetQuery = {}): Promise<Balance> {
    const o = strictObj(await this.get(`/address/${address}`, 'address'));
    const c = asObj(o.chain_stats);
    const m = asObj(o.mempool_stats);
    const conf = BigInt(str(c.funded_txo_sum) ?? '0') - BigInt(str(c.spent_txo_sum) ?? '0');
    const mem = BigInt(str(m.funded_txo_sum) ?? '0') - BigInt(str(m.spent_txo_sum) ?? '0');
    return { network: this.descriptor.networkId, address, asset: nativeRef(this.descriptor), amount: amountFromRaw(conf, BTC), breakdown: { confirmed: amountFromRaw(conf, BTC), mempool: amountFromRaw(mem, BTC) }, atBlock: null, native: o };
  }
  async getFees(): Promise<FeeEstimate> {
    const o = strictObj(await this.get('/fee-estimates', 'fee estimates'));
    const pick = (k: string) => {
      if (o[k] === undefined) throw new ChainIntelError('data_inconsistent', `fee-estimates lacks target ${k}`, { network: this.descriptor.networkId });
      return amountFromDecimal(o[k], null);
    };
    return { network: this.descriptor.networkId, model: 'sat-per-vbyte', asOf: null, tiers: [{ label: 'fast', price: pick('1'), unit: 'sat/vB' }, { label: 'standard', price: pick('6'), unit: 'sat/vB' }, { label: 'slow', price: pick('144'), unit: 'sat/vB' }], parameters: {}, native: o };
  }
  private async txsPage(address: string, cursor: string | undefined): Promise<any[]> {
    const c = cursorDecode(cursor);
    return asArr(await this.get(c?.last ? `/address/${address}/txs/chain/${c.last}` : `/address/${address}/txs`, 'address history'));
  }
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    const txs = await this.txsPage(address, q.cursor);
    const limit = clampLimit(q.limit, 25, 50);
    const items: TransactionSummary[] = txs.slice(0, limit).map((t) => {
      const st = asObj(t.status);
      return {
        network: this.descriptor.networkId, hash: String(t.txid), status: st.confirmed === true ? 'success' : 'pending', block: st.confirmed === true ? { number: str(st.block_height), hash: str(st.block_hash) } : null,
        timestamp: st.block_time !== undefined ? tsFromSeconds(str(st.block_time)!) : null, cursor: String(t.txid), native: t,
      };
    });
    const lastConfirmed = [...items].reverse().find((i) => i.block);
    return { items, nextCursor: items.length === limit && lastConfirmed ? cursorEncode({ last: lastConfirmed.hash }) : null, warnings: ['first page lists unconfirmed transactions first, then up to 25 confirmed'] };
  }
  private outputsAsTransfers(t: Transaction, only?: string): Transfer[] {
    return (t.outputs ?? []).filter((o) => o.amount && (!only || o.address === only)).map((o) => ({
      network: this.descriptor.networkId, txHash: t.hash, index: String(o.index), kind: 'utxo-output' as const, from: null, to: o.address, asset: o.asset, amount: o.amount!, block: t.block, timestamp: t.timestamp, native: t.native,
    }));
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    const warnings = ['UTXO model: each item is a transaction output; there is no single sender (see Transaction.inputs)'];
    if (q.txHash) return { items: this.outputsAsTransfers(await this.getTransaction(q.txHash)), nextCursor: null, warnings };
    if (q.address) {
      const tip = await this.tip();
      const txs = await this.txsPage(q.address, q.cursor);
      const items = txs.slice(0, clampLimit(q.limit, 25, 50)).flatMap((t) => this.outputsAsTransfers(this.txOf(asObj(t), tip), q.address));
      const lastConfirmed = [...txs].reverse().find((t) => asObj(t.status).confirmed === true);
      return { items, nextCursor: txs.length >= 25 && lastConfirmed ? cursorEncode({ last: String(lastConfirmed.txid) }) : null, warnings: [...warnings, 'only outputs paying this address are listed'] };
    }
    throw new ChainIntelError('invalid_input', 'provide txHash or address', { network: this.descriptor.networkId });
  }
}

// ═══════════════ Bitcoin Core ═══════════════
export class BitcoinCoreAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  readonly verification = 'fixture' as const;
  private readonly rpc: JsonRpcClient;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.rpc = new JsonRpcClient(ctx.pool);
    const noAddr = 'Bitcoin Core keeps no address index';
    const noToken = 'Bitcoin has a single asset (BTC); Runes/BRC-20/Ordinals need a dedicated indexer';
    const tx = P('lookup of non-mempool transactions needs txindex=1 on the node; fee/inputs need Core >= 25 with undo data', 'node option txindex=1');
    const hist = U(`${noAddr}; address history is not possible`, 'an address-indexed backend: use backend "esplora" (electrs/esplora)');
    this.capabilities = matrix({
      block: S, transaction: tx, wallet: P(`${noAddr}: balance comes from scantxoutset over the current UTXO set (confirmed, slow, one scan at a time); existence of never-used addresses is unknowable`),
      balance: P('scantxoutset over the current UTXO set: confirmed only; can take minutes on mainnet', 'a node with the UTXO set (not pruned below it)'),
      tokenBalances: U(noToken), token: U(noToken), contract: U('Bitcoin Script has no contract accounts to query'),
      transfers: P('UTXO outputs of a given transaction or block-level transactions only; no address queries', 'esplora backend for address queries'),
      nft: U(noToken), events: U('Bitcoin has no event log'), fees: S, history: hist, monitoring: monitoringFrom(tx, hist),
    });
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const actual = str(await this.rpc.call('getblockhash', [0]));
    return { ok: expected === null || expected === actual, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    return String(await this.rpc.call('getblockcount'));
  }
  private async tip(): Promise<number> {
    return Number(await this.getLatestBlockNumber());
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    const tip = await this.tip();
    let hash: string;
    if (ref === 'latest') hash = String(await this.rpc.call('getbestblockhash'));
    else if (ref === 'finalized') hash = String(await this.rpc.call('getblockhash', [tip - (this.descriptor.finality.recommendedConfirmations ?? 1) + 1]));
    else if ('number' in ref) {
      if (BigInt(ref.number) > BigInt(tip)) throw notFound(this.descriptor, 'block');
      hash = String(await this.rpc.call('getblockhash', [Number(ref.number)]));
    } else hash = ref.hash;
    let o: any;
    try {
      o = strictObj(await this.rpc.call('getblock', [hash, 1]));
    } catch (e) {
      if (e instanceof RpcError && e.rpcCode === -5) throw notFound(this.descriptor, 'block');
      throw e;
    }
    const h = toInt(o.height);
    const ids = asArr(o.tx).map(String);
    return {
      network: this.descriptor.networkId, number: str(o.height), hash: str(o.hash), parentHash: str(o.previousblockhash), timestamp: o.time !== undefined ? tsFromSeconds(str(o.time)!) : null,
      transactionCount: toInt(o.nTx) ?? ids.length, transactionHashes: ids, finality: finalityFor(h !== null ? tip - h + 1 : null, this.descriptor.finality.recommendedConfirmations), native: o,
    };
  }
  private io(v: any, i: number, isVin: boolean): UtxoIo {
    if (isVin) {
      if (v.coinbase !== undefined) return { index: i, address: null, asset: utxoAsset(this.descriptor), amount: null };
      const p = asObj(v.prevout);
      return { index: i, address: str(asObj(p.scriptPubKey).address), asset: utxoAsset(this.descriptor), amount: p.value !== undefined ? btcDec(p.value) : null, ref: { txHash: String(v.txid), index: toInt(v.vout) ?? 0 } };
    }
    return { index: i, address: str(asObj(v.scriptPubKey).address), asset: utxoAsset(this.descriptor), amount: btcDec(v.value) };
  }
  async getTransaction(hash: string): Promise<Transaction> {
    let t: any;
    try {
      try {
        t = strictObj(await this.rpc.call('getrawtransaction', [hash, 2]));
      } catch (e) {
        if (e instanceof RpcError && e.rpcCode !== -5) t = strictObj(await this.rpc.call('getrawtransaction', [hash, true]));
        else throw e;
      }
    } catch (e) {
      if (e instanceof RpcError && e.rpcCode === -5) throw notFound(this.descriptor, 'transaction (is txindex=1 enabled?)');
      throw e;
    }
    const conf = toInt(t.confirmations) ?? 0;
    const mined = t.blockhash !== undefined;
    let height: string | null = null;
    if (mined) {
      try {
        height = str(strictObj(await this.rpc.call('getblockheader', [t.blockhash])).height);
      } catch {
        height = null;
      }
    }
    const vout = asArr(t.vout);
    const total = vout.reduce((s: bigint, o: any) => s + (btcDec(o.value).raw ? BigInt(btcDec(o.value).raw!) : 0n), 0n);
    return {
      network: this.descriptor.networkId, hash: String(t.txid), status: mined ? 'success' : 'pending', nativeStatus: mined ? 'confirmed' : 'mempool', finality: finalityFor(conf, this.descriptor.finality.recommendedConfirmations),
      block: mined ? { number: height, hash: str(t.blockhash) } : null, index: null, timestamp: t.blocktime !== undefined ? tsFromSeconds(str(t.blocktime)!) : null, from: null, to: vout.length === 1 ? str(asObj(asObj(vout[0]).scriptPubKey).address) : null,
      value: amountFromRaw(total, BTC), fee: t.fee !== undefined ? btcDec(t.fee) : null, inputs: asArr(t.vin).map((v, i) => this.io(v, i, true)), outputs: vout.map((v, i) => this.io(v, i, false)), kind: 'utxo', native: t,
    };
  }
  private async scan(address: string): Promise<{ total: unknown; height: unknown; o: any }> {
    const o = strictObj(await this.rpc.call('scantxoutset', ['start', [`addr(${address})`]]));
    if (o.success !== true) throw new ChainIntelError('upstream_error', 'scantxoutset did not complete (another scan may be running)', { network: this.descriptor.networkId, retriable: true });
    return { total: o.total_amount, height: o.height, o };
  }
  async getWallet(address: string): Promise<Wallet> {
    const s = await this.scan(address);
    const bal = btcDec(s.total);
    return { network: this.descriptor.networkId, address, exists: bal.raw !== '0' ? true : null, isContract: false, nativeBalance: bal, sequence: null, native: s.o };
  }
  async getBalance(address: string, _a: AssetQuery = {}): Promise<Balance> {
    const s = await this.scan(address);
    return { network: this.descriptor.networkId, address, asset: nativeRef(this.descriptor), amount: btcDec(s.total), atBlock: str(s.height), native: s.o };
  }
  async getFees(): Promise<FeeEstimate> {
    const out: { label: string; target: number }[] = [{ label: 'fast', target: 2 }, { label: 'standard', target: 6 }, { label: 'slow', target: 144 }];
    const tiers = [];
    const raw: unknown[] = [];
    for (const t of out) {
      const r = strictObj(await this.rpc.call('estimatesmartfee', [t.target]));
      raw.push(r);
      if (r.feerate === undefined) throw new ChainIntelError('upstream_error', `node cannot estimate fee for ${t.target} blocks yet (${asArr(r.errors).join('; ').slice(0, 100)})`, { network: this.descriptor.networkId });
      // feerate vem em BTC/kvB → sat/vB = ×1e8 / 1000 = ×1e5
      const perKvb = amountFromDecimal(r.feerate, BTC).raw;
      if (perKvb === null) throw new ChainIntelError('data_inconsistent', 'feerate has more than 8 decimals', { network: this.descriptor.networkId });
      tiers.push({ label: t.label, price: amountFromDecimal(formatUnits(BigInt(perKvb), 3), null), unit: 'sat/vB' });
    }
    return { network: this.descriptor.networkId, model: 'sat-per-vbyte', asOf: null, tiers, parameters: {}, native: raw };
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    if (!q.txHash) throw new ChainIntelError('invalid_input', 'bitcoin core backend supports txHash only', { network: this.descriptor.networkId });
    const t = await this.getTransaction(q.txHash);
    const items: Transfer[] = (t.outputs ?? []).filter((o) => o.amount).map((o) => ({
      network: this.descriptor.networkId, txHash: t.hash, index: String(o.index), kind: 'utxo-output', from: null, to: o.address, asset: o.asset, amount: o.amount!, block: t.block, timestamp: t.timestamp, native: t.native,
    }));
    return { items, nextCursor: null, warnings: ['UTXO model: each item is a transaction output; there is no single sender'] };
  }
}
