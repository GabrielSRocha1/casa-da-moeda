import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, Balance, Block, BlockRef, ChainEvent, Contract, EventQuery, FeeEstimate, NetworkDescriptor, Nft, Page, PageQuery, Token, Transaction, TransactionSummary, Transfer, TransferQuery, Wallet,
} from '../model/types.ts';
import { amountFromRaw } from '../model/amount.ts';
import { JsonRpcClient, RpcError } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, strictObj } from '../util/json.ts';
import { tsFromMillis } from '../util/time.ts';
import { cursorDecode, cursorEncode, nativeRef, notFound, tokenRef } from './shared.ts';

const SUI_COIN = '0x2::sui::SUI';
const MIST = 9;
const TX_OPTS = { showInput: true, showEffects: true, showEvents: false, showBalanceChanges: true };

export class SuiAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  readonly verification = 'fixture' as const;
  readonly notices = [
    'DEPRECATED INTERFACE: this adapter uses the Sui JSON-RPC API, which Mysten Labs is retiring in favor of gRPC and GraphQL (providers announced end of support around 2026-09-25). Point it only at a node/provider that still serves JSON-RPC, or add a gRPC/GraphQL adapter for the "sui" family.',
  ];
  private readonly rpc: JsonRpcClient;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.rpc = new JsonRpcClient(ctx.pool);
    const hist = S;
    this.capabilities = matrix({
      block: P('Sui blocks are checkpoints (batches of transactions); there is no per-transaction block'),
      transaction: S, wallet: P('Sui has no on-chain account record: existence cannot be determined, only SUI balance and owned objects'),
      balance: S,
      tokenBalances: S, token: P('coin metadata and total supply; coins without registered metadata lack symbol/decimals'),
      contract: P('package object and its module names; no source or verified ABI'),
      transfers: P('derived from transaction balance changes (no explicit transfer events): kind "balance-change", counterparties are not paired'),
      nft: P('owned objects that publish Display metadata are treated as NFTs; this is a heuristic, not a standard'),
      events: S, fees: P('reference gas price only; the cost of a transaction depends on computation and storage'),
      history: hist, monitoring: monitoringFrom(S, hist),
    });
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const actual = str(await this.rpc.call('sui_getChainIdentifier'));
    return { ok: expected === null || expected === actual, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    return String(await this.rpc.call('sui_getLatestCheckpointSequenceNumber'));
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    const id = ref === 'latest' || ref === 'finalized' ? await this.getLatestBlockNumber() : 'number' in ref ? ref.number : ref.hash;
    let c: any;
    try {
      c = strictObj(await this.rpc.call('sui_getCheckpoint', [id]));
    } catch (e) {
      if (e instanceof RpcError) throw notFound(this.descriptor, 'checkpoint');
      throw e;
    }
    const txs = asArr(c.transactions).map(String);
    return {
      network: this.descriptor.networkId, number: str(c.sequenceNumber), hash: str(c.digest), parentHash: str(c.previousDigest), timestamp: c.timestampMs !== undefined ? tsFromMillis(str(c.timestampMs)!) : null,
      transactionCount: txs.length, transactionHashes: txs, finality: 'finalized', native: c,
    };
  }
  private async tx(hash: string): Promise<any> {
    try {
      return strictObj(await this.rpc.call('sui_getTransactionBlock', [hash, TX_OPTS]));
    } catch (e) {
      if (e instanceof RpcError) throw notFound(this.descriptor, 'transaction');
      throw e;
    }
  }
  private feeOf(g: any) {
    const net = BigInt(str(g.computationCost) ?? '0') + BigInt(str(g.storageCost) ?? '0') - BigInt(str(g.storageRebate) ?? '0');
    return amountFromRaw(net, MIST);
  }
  private txOf(t: any): Transaction {
    const eff = asObj(t.effects);
    const ok = asObj(eff.status).status === 'success';
    const data = asObj(asObj(t.transaction).data);
    return {
      network: this.descriptor.networkId, hash: String(t.digest), status: eff.status ? (ok ? 'success' : 'failed') : 'unknown', nativeStatus: str(asObj(eff.status).status) ? `${str(asObj(eff.status).status)}${asObj(eff.status).error ? ': ' + String(asObj(eff.status).error).slice(0, 160) : ''}` : null,
      finality: t.checkpoint !== undefined ? 'finalized' : 'confirmed', block: t.checkpoint !== undefined ? { number: str(t.checkpoint), hash: null } : null, index: null,
      timestamp: t.timestampMs !== undefined ? tsFromMillis(str(t.timestampMs)!) : null, from: str(data.sender), to: null, value: null, fee: eff.gasUsed ? this.feeOf(asObj(eff.gasUsed)) : null,
      kind: str(asObj(data.transaction).kind), native: t,
    };
  }
  async getTransaction(hash: string): Promise<Transaction> {
    return this.txOf(await this.tx(hash));
  }
  async getWallet(address: string): Promise<Wallet> {
    const b = strictObj(await this.rpc.call('suix_getBalance', [address, SUI_COIN]));
    return { network: this.descriptor.networkId, address, exists: null, isContract: false, nativeBalance: amountFromRaw(BigInt(str(b.totalBalance) ?? '0'), MIST), sequence: null, native: b };
  }
  private async meta(coinType: string): Promise<{ decimals: number | null; symbol: string | null; name: string | null; raw: unknown }> {
    if (coinType === SUI_COIN) return { decimals: MIST, symbol: 'SUI', name: 'Sui', raw: null };
    const m = await this.rpc.call('suix_getCoinMetadata', [coinType]);
    const o = asObj(m);
    return { decimals: typeof o.decimals === 'number' ? o.decimals : null, symbol: str(o.symbol), name: str(o.name), raw: m };
  }
  async getBalance(address: string, asset: AssetQuery = {}): Promise<Balance> {
    const coin = asset.token ?? SUI_COIN;
    const b = strictObj(await this.rpc.call('suix_getBalance', [address, coin]));
    const m = await this.meta(coin);
    return {
      network: this.descriptor.networkId, address, asset: coin === SUI_COIN ? nativeRef(this.descriptor) : tokenRef(coin, 'coin', m.symbol, m.decimals), amount: amountFromRaw(BigInt(str(b.totalBalance) ?? '0'), m.decimals), atBlock: null, native: b,
    };
  }
  async getTokenBalances(address: string, o: PageQuery & { tokens?: string[] }): Promise<Page<Balance>> {
    const all = asArr(await this.rpc.call('suix_getAllBalances', [address])).filter((b) => b.coinType !== SUI_COIN && (!o.tokens || o.tokens.includes(String(b.coinType))));
    const limit = clampLimit(o.limit, 50, 200);
    const off = Number(cursorDecode(o.cursor)?.offset ?? 0);
    const page = all.slice(off, off + limit);
    const items: Balance[] = [];
    for (const b of page) {
      const m = await this.meta(String(b.coinType)).catch(() => ({ decimals: null, symbol: null, name: null, raw: null }));
      items.push({ network: this.descriptor.networkId, address, asset: tokenRef(String(b.coinType), 'coin', m.symbol, m.decimals), amount: amountFromRaw(BigInt(str(b.totalBalance) ?? '0'), m.decimals), atBlock: null, native: b });
    }
    return { items, nextCursor: off + limit < all.length ? cursorEncode({ offset: off + limit }) : null, warnings: [] };
  }
  async getToken(id: string): Promise<Token> {
    const [m, s] = await Promise.all([this.meta(id), this.rpc.call('suix_getTotalSupply', [id]).catch((e) => (e instanceof RpcError ? null : Promise.reject(e)))]);
    if (m.raw === null && id !== SUI_COIN && s === null) throw notFound(this.descriptor, 'coin type');
    const v = str(asObj(s).value);
    return { network: this.descriptor.networkId, id, standard: 'coin', symbol: m.symbol, name: m.name, decimals: m.decimals, totalSupply: v !== null ? amountFromRaw(BigInt(v), m.decimals) : null, native: { metadata: m.raw, supply: s } };
  }
  async getContract(address: string): Promise<Contract> {
    const net = this.descriptor.networkId;
    const o = strictObj(await this.rpc.call('sui_getObject', [address, { showType: true, showOwner: true }]));
    if (o.error || !o.data) return { network: net, address, kind: 'not-found', isContract: false, codeSize: null, codeHash: null, standards: [], implementation: null, native: o };
    const d = asObj(o.data);
    const isPkg = d.type === 'package';
    let modules: string[] = [];
    if (isPkg) modules = Object.keys(strictObj(await this.rpc.call('sui_getNormalizedMoveModulesByPackage', [address])));
    return { network: net, address, kind: isPkg ? 'package' : 'object', isContract: isPkg, codeSize: null, codeHash: null, standards: isPkg ? ['move-package'] : [], implementation: null, native: { object: o, modules } };
  }
  private transfersOf(t: any): Transfer[] {
    const tx = this.txOf(t);
    if (tx.status !== 'success') return [];
    return asArr(t.balanceChanges).flatMap((b, i): Transfer[] => {
      const owner = asObj(b.owner);
      const addr = str(owner.AddressOwner) ?? str(owner.ObjectOwner);
      const amt = BigInt(str(b.amount) ?? '0');
      if (amt === 0n) return [];
      const coin = String(b.coinType);
      return [{
        network: this.descriptor.networkId, txHash: tx.hash, index: String(i), kind: 'balance-change', from: amt < 0n ? addr : null, to: amt > 0n ? addr : null,
        asset: coin === SUI_COIN ? nativeRef(this.descriptor) : tokenRef(coin, 'coin', null, null), amount: amountFromRaw(amt < 0n ? -amt : amt, coin === SUI_COIN ? MIST : null), block: tx.block, timestamp: tx.timestamp, native: b,
      }];
    });
  }
  private async query(filter: unknown, options: unknown, cursor: string | undefined, limit: number) {
    const c = cursorDecode(cursor);
    const r = strictObj(await this.rpc.call('suix_queryTransactionBlocks', [{ filter, options }, c?.cursor ?? null, limit, true]));
    return { data: asArr(r.data), next: r.hasNextPage === true ? str(r.nextCursor) : null };
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    const warnings = ['derived from balance changes: "from" is an address whose balance decreased, "to" one whose balance increased; they are not paired, and gas is included in the sender\'s SUI change'];
    if (q.txHash) return { items: this.transfersOf(await this.tx(q.txHash)), nextCursor: null, warnings };
    if (q.address) {
      const limit = clampLimit(q.limit, 20, 50);
      const r = await this.query({ FromOrToAddress: { addr: q.address } }, TX_OPTS, q.cursor, limit);
      const items = r.data.flatMap((t) => this.transfersOf(asObj(t))).filter((x) => (x.from === q.address || x.to === q.address) && (!q.asset || x.asset.id === q.asset));
      return { items, nextCursor: r.next ? cursorEncode({ cursor: r.next }) : null, warnings };
    }
    throw new ChainIntelError('invalid_input', 'provide txHash or address', { network: this.descriptor.networkId });
  }
  async getNfts(address: string, q: PageQuery): Promise<Page<Nft>> {
    const c = cursorDecode(q.cursor);
    const r = strictObj(await this.rpc.call('suix_getOwnedObjects', [address, { options: { showType: true, showDisplay: true } }, c?.cursor ?? null, clampLimit(q.limit, 25, 50)]));
    const items: Nft[] = asArr(r.data)
      .map((o) => asObj(o.data))
      .filter((d) => d.objectId && asObj(asObj(d.display).data).image_url !== undefined)
      .map((d) => ({
        network: this.descriptor.networkId, collection: str(d.type), tokenId: String(d.objectId), standard: 'sui-object-display', owner: address, uri: str(asObj(asObj(d.display).data).image_url), balance: null, native: d,
      }));
    return { items, nextCursor: r.hasNextPage === true ? cursorEncode({ cursor: String(str(r.nextCursor)) }) : null, warnings: ['heuristic: objects with Display.image_url; coins and objects without Display are skipped'] };
  }
  async getNft(_collection: string, tokenId: string): Promise<Nft> {
    const o = strictObj(await this.rpc.call('sui_getObject', [tokenId, { showType: true, showOwner: true, showDisplay: true }]));
    const d = asObj(o.data);
    if (!d.objectId) throw notFound(this.descriptor, 'object');
    const owner = asObj(d.owner);
    return { network: this.descriptor.networkId, collection: str(d.type), tokenId, standard: 'sui-object-display', owner: str(owner.AddressOwner), uri: str(asObj(asObj(d.display).data).image_url), balance: null, native: o };
  }
  async getEvents(q: EventQuery): Promise<Page<ChainEvent>> {
    let filter: unknown;
    if (q.native?.filter) filter = q.native.filter;
    else if (q.txHash) filter = { Transaction: q.txHash };
    else if (q.emitter) filter = { Package: q.emitter };
    else throw new ChainIntelError('invalid_input', 'provide txHash, emitter (package id) or native.filter', { network: this.descriptor.networkId });
    const c = cursorDecode(q.cursor);
    const r = strictObj(await this.rpc.call('suix_queryEvents', [filter, c?.cursor ?? null, clampLimit(q.limit, 50, 100), false]));
    const items: ChainEvent[] = asArr(r.data).map((e) => ({
      network: this.descriptor.networkId, txHash: str(asObj(e.id).txDigest), index: str(asObj(e.id).eventSeq) ?? '0', emitter: str(e.packageId), name: str(e.type), fields: asObj(e.parsedJson), block: null,
      timestamp: e.timestampMs !== undefined ? tsFromMillis(str(e.timestampMs)!) : null, native: e,
    }));
    return { items, nextCursor: r.hasNextPage === true && r.nextCursor ? cursorEncode({ cursor: r.nextCursor as never }) : null, warnings: [] };
  }
  async getFees(): Promise<FeeEstimate> {
    const p = str(await this.rpc.call('suix_getReferenceGasPrice'));
    if (p === null) throw new ChainIntelError('data_inconsistent', 'no reference gas price', { network: this.descriptor.networkId });
    return { network: this.descriptor.networkId, model: 'reference-gas-price', asOf: null, tiers: [{ label: 'standard', price: amountFromRaw(BigInt(p), MIST), unit: 'gas-unit' }], parameters: {}, native: p };
  }
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    const r = await this.query({ FromOrToAddress: { addr: address } }, { showEffects: true }, q.cursor, clampLimit(q.limit, 25, 50));
    const items: TransactionSummary[] = r.data.map((t) => {
      const o = asObj(t);
      const st = str(asObj(asObj(o.effects).status).status);
      return {
        network: this.descriptor.networkId, hash: String(o.digest), status: st === 'success' ? 'success' : st === 'failure' ? 'failed' : 'unknown', block: o.checkpoint !== undefined ? { number: str(o.checkpoint), hash: null } : null,
        timestamp: o.timestampMs !== undefined ? tsFromMillis(str(o.timestampMs)!) : null, cursor: String(o.digest), native: t,
      };
    });
    return { items, nextCursor: r.next ? cursorEncode({ cursor: r.next }) : null, warnings: [] };
  }
}
