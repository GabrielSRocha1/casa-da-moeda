import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, Balance, Block, BlockRef, ChainEvent, EventQuery, Finality, NetworkDescriptor, Page, Transfer, TransferQuery, Wallet,
} from '../model/types.ts';
import { amountFromRaw, type Amount } from '../model/amount.ts';
import type { EndpointPool } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom } from '../core/adapter.ts';
import { asArr, asObj, str, toInt, strictObj } from '../util/json.ts';
import { tsFromMillis } from '../util/time.ts';
import { getJson, nativeRef, notFound } from './shared.ts';

const PLANCK = 10;

export class PolkadotAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  readonly verification = 'fixture' as const;
  readonly notices = [
    'Polkadot support targets substrate-api-sidecar for the relay chain. Parachains (e.g. Asset Hub, with tokens/NFTs/contracts) are separate networks and can be added as new descriptors of this family.',
    'The Polkadot relay chain has no transaction-by-hash or address-history lookup without an indexer; those features are declared unsupported.',
    'The network identity check compares only the first 16 bytes of the genesis hash (the CAIP-2 reference); the full hash was not confirmed.',
  ];
  private readonly pool: EndpointPool;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.pool = ctx.pool;
    const noIdx = 'an indexer (e.g. Subscan or SubQuery)';
    const tx = U('the Substrate node API cannot look up an extrinsic by hash; only blocks can be read', noIdx);
    const hist = U('address history is not available from a node or sidecar', noIdx);
    this.capabilities = matrix({
      block: S, transaction: tx, wallet: P('exists is inferred (nonce or balance above zero); a never-used address is indistinguishable from an empty one'),
      balance: S, tokenBalances: U('the relay chain has a single native asset; assets live on parachains such as Asset Hub', 'a parachain network descriptor'),
      token: U('the relay chain has no token registry', 'a parachain network descriptor'), contract: U('the relay chain has no smart contracts', 'a smart-contract parachain'),
      transfers: P('balances.Transfer events of one block (blockNumber); no lookup by transaction hash or address', noIdx),
      nft: U('the relay chain has no NFTs', 'a parachain network descriptor'), events: P('all events of one block (blockNumber), grouped by extrinsic', noIdx),
      fees: U('a Substrate fee depends on the weight and length of a concrete extrinsic; there is no network-wide price to read', 'estimating a concrete extrinsic'),
      history: hist, monitoring: monitoringFrom(tx, hist),
    });
  }
  private get(path: string, what: string, q?: Record<string, string | number | undefined>) {
    return getJson(this.pool, this.descriptor, path, q, what);
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const actual = str(strictObj(await this.get('/transaction/material', 'chain material', { noMeta: 'true' })).genesisHash);
    const ok = expected === null || (actual !== null && actual.toLowerCase().startsWith(expected.toLowerCase()));
    return { ok, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    const n = str(strictObj(await this.get('/blocks/head', 'head block', { noFees: 'true' })).number);
    if (n === null) throw new ChainIntelError('data_inconsistent', 'head block has no number', { network: this.descriptor.networkId });
    return n;
  }
  private timestampOf(b: any): ReturnType<typeof tsFromMillis> {
    for (const e of asArr(b.extrinsics)) {
      const m = asObj(e.method);
      if (m.pallet === 'timestamp' && m.method === 'set') {
        const now = str(asObj(e.args).now);
        if (now !== null && /^\d+$/.test(now)) return tsFromMillis(now);
      }
    }
    return null;
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    const id = ref === 'latest' || ref === 'finalized' ? 'head' : 'number' in ref ? ref.number : ref.hash;
    const q = { noFees: 'true', ...(ref === 'latest' ? { finalized: 'false' } : {}) };
    const b = strictObj(await this.get(`/blocks/${id}`, 'block', q));
    if (b.number === undefined) throw notFound(this.descriptor, 'block');
    let fin: Finality = 'unknown';
    if (ref === 'finalized') fin = 'finalized';
    else if (ref === 'latest') fin = 'unconfirmed';
    else {
      const head = strictObj(await this.get('/blocks/head', 'finalized head', { noFees: 'true' }));
      fin = head.number !== undefined && BigInt(str(b.number)!) <= BigInt(str(head.number)!) ? 'finalized' : 'unconfirmed';
    }
    const ex = asArr(b.extrinsics);
    return {
      network: this.descriptor.networkId, number: str(b.number), hash: str(b.hash), parentHash: str(b.parentHash), timestamp: this.timestampOf(b), transactionCount: ex.length,
      transactionHashes: ex.map((e) => String(asObj(e).hash)), finality: fin, native: b,
    };
  }
  async getWallet(address: string): Promise<Wallet> {
    const b = await this.balanceInfo(address);
    return { network: this.descriptor.networkId, address, exists: b.total.raw !== '0' || b.nonce !== '0', isContract: false, nativeBalance: b.total, sequence: b.nonce, native: b.raw };
  }
  private async balanceInfo(address: string): Promise<{ total: Amount; nonce: string; parts: Record<string, Amount>; raw: unknown; at: string | null }> {
    const r = strictObj(await this.get(`/accounts/${address}/balance-info`, 'balance info'));
    const need = (k: string): bigint => {
      const v = str(r[k]);
      if (v === null || !/^\d+$/.test(v)) throw new ChainIntelError('data_inconsistent', `balance-info lacks ${k}`, { network: this.descriptor.networkId });
      return BigInt(v);
    };
    const free = need('free');
    const reserved = need('reserved');
    const parts: Record<string, Amount> = { free: amountFromRaw(free, PLANCK), reserved: amountFromRaw(reserved, PLANCK) };
    const frozen = str(r.frozen) ?? str(r.miscFrozen);
    if (frozen && /^\d+$/.test(frozen)) parts.frozen = amountFromRaw(BigInt(frozen), PLANCK);
    if (str(r.transferable) && /^\d+$/.test(str(r.transferable)!)) parts.transferable = amountFromRaw(BigInt(str(r.transferable)!), PLANCK);
    return { total: amountFromRaw(free + reserved, PLANCK), nonce: str(r.nonce) ?? '0', parts, raw: r, at: str(asObj(r.at).height) };
  }
  async getBalance(address: string, _a: AssetQuery = {}): Promise<Balance> {
    const b = await this.balanceInfo(address);
    return { network: this.descriptor.networkId, address, asset: nativeRef(this.descriptor), amount: b.total, breakdown: b.parts, atBlock: b.at, native: b.raw };
  }
  private async blockEvents(n: string): Promise<{ block: any; events: { ext: any | null; extIndex: string; ev: any; i: number }[] }> {
    const b = strictObj(await this.get(`/blocks/${n}`, 'block', { noFees: 'true' }));
    if (b.number === undefined) throw notFound(this.descriptor, 'block');
    const out: { ext: any | null; extIndex: string; ev: any; i: number }[] = [];
    asArr(asObj(b.onInitialize).events).forEach((ev, i) => out.push({ ext: null, extIndex: 'init', ev, i }));
    asArr(b.extrinsics).forEach((ext, xi) => asArr(asObj(ext).events).forEach((ev, i) => out.push({ ext, extIndex: String(xi), ev, i })));
    asArr(asObj(b.onFinalize).events).forEach((ev, i) => out.push({ ext: null, extIndex: 'fin', ev, i }));
    return { block: b, events: out };
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    if (!q.blockNumber) throw new ChainIntelError('invalid_input', 'Polkadot transfers are read per block: provide blockNumber', { network: this.descriptor.networkId });
    const { block, events } = await this.blockEvents(q.blockNumber);
    const ts = this.timestampOf(block);
    const items: Transfer[] = [];
    for (const { ext, extIndex, ev, i } of events) {
      const m = asObj(ev.method);
      if (m.pallet !== 'balances' || m.method !== 'Transfer') continue;
      const d = asArr(ev.data);
      const amount = str(d[2]);
      if (d.length < 3 || amount === null || !/^\d+$/.test(amount)) continue;
      if (q.address && str(d[0]) !== q.address && str(d[1]) !== q.address) continue;
      items.push({
        network: this.descriptor.networkId, txHash: ext ? String(asObj(ext).hash) : `${str(block.hash)}:${extIndex}`, index: `${extIndex}.${i}`, kind: 'transfer', from: str(d[0]), to: str(d[1]), asset: nativeRef(this.descriptor),
        amount: amountFromRaw(BigInt(amount), PLANCK), block: { number: str(block.number), hash: str(block.hash) }, timestamp: ts, native: ev,
      });
    }
    return { items, nextCursor: null, warnings: ['balances.Transfer events of this block only; addresses are as formatted by the sidecar (check its ss58 prefix)'] };
  }
  async getEvents(q: EventQuery): Promise<Page<ChainEvent>> {
    if (!q.blockNumber) throw new ChainIntelError('invalid_input', 'Polkadot events are read per block: provide blockNumber', { network: this.descriptor.networkId });
    const { block, events } = await this.blockEvents(q.blockNumber);
    const ts = this.timestampOf(block);
    const items: ChainEvent[] = events.map(({ ext, extIndex, ev, i }) => {
      const m = asObj(ev.method);
      return {
        network: this.descriptor.networkId, txHash: ext ? String(asObj(ext).hash) : null, index: `${extIndex}.${i}`, emitter: null, name: `${String(m.pallet)}.${String(m.method)}`, fields: { data: asArr(ev.data) },
        block: { number: str(block.number), hash: str(block.hash) }, timestamp: ts, native: ev,
      };
    });
    const limit = Math.min(q.limit ?? 200, 500);
    return { items: items.slice(0, limit), nextCursor: null, warnings: items.length > limit ? [`${items.length - limit} more events in this block were cut by limit`] : [] };
  }
}
