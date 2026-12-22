import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, AssetRef, Balance, Block, BlockRef, Contract, FeeEstimate, Finality, NetworkDescriptor, Nft, Page, PageQuery, Token, Transaction, TransactionSummary, Transfer, TransferQuery, UtxoIo, Wallet,
} from '../model/types.ts';
import { amountFromRaw, type Amount } from '../model/amount.ts';
import type { EndpointPool } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, toInt, strictObj } from '../util/json.ts';
import { tsFromSeconds } from '../util/time.ts';
import { cursorDecode, cursorEncode, getJson, nativeRef, notFound, tokenRef } from './shared.ts';

const LOVELACE = 6;

export class CardanoAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  readonly verification = 'fixture' as const;
  readonly notices = ['Cardano support targets the Blockfrost API (send the project_id header via the endpoint headers). Other Cardano indexers need their own adapter.'];
  private readonly pool: EndpointPool;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.pool = ctx.pool;
    const hist = S;
    this.capabilities = matrix({
      block: S, transaction: S,
      wallet: P('per payment address; a wallet usually spans many addresses under one stake key (not aggregated here)'),
      balance: P('per payment address (not aggregated over the stake key)'),
      tokenBalances: P('native assets held at this address; decimals are not on-chain (off-chain registry) and stay null'),
      token: P('native asset: supply, policy, mint count and registry/on-chain metadata; decimals only when the registry provides them'),
      contract: P('script-address flag only; scripts and datums are not decoded'),
      transfers: P('UTXO outputs of transactions (no single sender); by-address queries inspect a bounded page of its transactions'),
      nft: P('assets at the address whose total supply is 1 (CIP-25/68 NFTs); bounded by a per-request cap because each asset needs a supply lookup'),
      events: U('the Cardano ledger has no event log; script outputs and metadata are in the transaction'),
      fees: P('protocol fee parameters (fee = min_fee_a * size + min_fee_b); the exact fee of a transaction depends on its size'),
      history: hist, monitoring: monitoringFrom(S, hist),
    });
  }
  private get(path: string, what: string, q?: Record<string, string | number | undefined>) {
    return getJson(this.pool, this.descriptor, path, q, what);
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const actual = str(strictObj(await this.get('/genesis', 'genesis')).network_magic);
    return { ok: expected === null || expected === actual, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    const n = str(strictObj(await this.get('/blocks/latest', 'latest block')).height);
    if (n === null) throw new ChainIntelError('data_inconsistent', 'latest block has no height', { network: this.descriptor.networkId });
    return n;
  }
  private finalityOf(conf: number | null): Finality {
    if (conf === null) return 'unknown';
    const rec = this.descriptor.finality.recommendedConfirmations;
    return conf <= 0 ? 'pending' : rec !== null && conf >= rec ? 'finalized' : 'confirmed';
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    let b: any;
    if (ref === 'latest') b = await this.get('/blocks/latest', 'block');
    else if (ref === 'finalized') {
      const tip = BigInt(await this.getLatestBlockNumber());
      b = await this.get(`/blocks/${tip - BigInt(this.descriptor.finality.recommendedConfirmations ?? 1) + 1n}`, 'block');
    } else b = await this.get(`/blocks/${'number' in ref ? ref.number : ref.hash}`, 'block');
    b = asObj(b);
    const ids = b.tx_count === 0 ? [] : asArr(await this.get(`/blocks/${str(b.hash)}/txs`, 'block transactions', { count: 100 })).map(String);
    return {
      network: this.descriptor.networkId, number: str(b.height), hash: str(b.hash), parentHash: str(b.previous_block), timestamp: b.time !== undefined ? tsFromSeconds(str(b.time)!) : null,
      transactionCount: toInt(b.tx_count), transactionHashes: ids, finality: this.finalityOf(toInt(b.confirmations)), native: b,
    };
  }
  private unit(u: string): { asset: AssetRef; decimals: number | null } {
    return u === 'lovelace' ? { asset: nativeRef(this.descriptor), decimals: LOVELACE } : { asset: tokenRef(u, 'native-asset', null, null), decimals: null };
  }
  private amt(a: any): { asset: AssetRef; amount: Amount } {
    const { asset, decimals } = this.unit(String(a.unit));
    return { asset, amount: amountFromRaw(BigInt(str(a.quantity) ?? '0'), decimals) };
  }
  private ios(list: any[], isInput: boolean): UtxoIo[] {
    const out: UtxoIo[] = [];
    for (const x of list) {
      const idx = toInt(x.output_index) ?? 0;
      for (const a of asArr(x.amount)) {
        const m = this.amt(a);
        out.push({ index: idx, address: str(x.address), asset: m.asset, amount: m.amount, ...(isInput ? { ref: { txHash: String(x.tx_hash), index: idx } } : {}) });
      }
    }
    return out;
  }
  async getTransaction(hash: string): Promise<Transaction> {
    const [t, u] = await Promise.all([this.get(`/txs/${hash}`, 'transaction'), this.get(`/txs/${hash}/utxos`, 'transaction utxos')]);
    const o = asObj(t);
    const tip = Number(await this.getLatestBlockNumber());
    const h = toInt(o.block_height);
    const lov = asArr(o.output_amount).find((a: any) => a.unit === 'lovelace');
    const valid = o.valid_contract !== false;
    return {
      network: this.descriptor.networkId, hash, status: valid ? 'success' : 'failed', nativeStatus: `valid_contract:${String(valid)}`, finality: this.finalityOf(h !== null ? tip - h + 1 : null),
      block: { number: str(o.block_height), hash: str(o.block) }, index: toInt(o.index), timestamp: o.block_time !== undefined ? tsFromSeconds(str(o.block_time)!) : null, from: null, to: null,
      value: lov ? amountFromRaw(BigInt(str(lov.quantity)!), LOVELACE) : null, fee: o.fees !== undefined ? amountFromRaw(BigInt(str(o.fees)!), LOVELACE) : null,
      inputs: this.ios(asArr(asObj(u).inputs), true), outputs: this.ios(asArr(asObj(u).outputs), false), kind: 'utxo', native: { transaction: t, utxos: u },
    };
  }
  private async address(address: string): Promise<any | null> {
    try {
      return strictObj(await this.get(`/addresses/${address}`, 'address'));
    } catch (e) {
      if (e instanceof ChainIntelError && e.code === 'not_found') return null;
      throw e;
    }
  }
  async getWallet(address: string): Promise<Wallet> {
    const a = await this.address(address);
    const lov = a ? asArr(a.amount).find((x: any) => x.unit === 'lovelace') : null;
    return { network: this.descriptor.networkId, address, exists: a !== null, isContract: a ? a.script === true : false, nativeBalance: amountFromRaw(BigInt(str(asObj(lov).quantity) ?? '0'), LOVELACE), sequence: null, native: a };
  }
  async getBalance(address: string, asset: AssetQuery = {}): Promise<Balance> {
    const a = await this.address(address);
    const list = a ? asArr(a.amount) : [];
    const unit = asset.token ?? 'lovelace';
    const found = list.find((x: any) => x.unit === unit);
    const { asset: ref, decimals } = this.unit(unit);
    return { network: this.descriptor.networkId, address, asset: ref, amount: amountFromRaw(BigInt(str(asObj(found).quantity) ?? '0'), decimals), atBlock: null, native: found ?? null };
  }
  async getTokenBalances(address: string, o: PageQuery & { tokens?: string[] }): Promise<Page<Balance>> {
    const a = await this.address(address);
    const all = (a ? asArr(a.amount) : []).filter((x: any) => x.unit !== 'lovelace' && (!o.tokens || o.tokens.includes(String(x.unit))));
    const limit = clampLimit(o.limit, 50, 200);
    const off = Number(cursorDecode(o.cursor)?.offset ?? 0);
    const items: Balance[] = all.slice(off, off + limit).map((x: any) => ({ network: this.descriptor.networkId, address, asset: this.unit(String(x.unit)).asset, amount: amountFromRaw(BigInt(str(x.quantity)!), null), atBlock: null, native: x }));
    return { items, nextCursor: off + limit < all.length ? cursorEncode({ offset: off + limit }) : null, warnings: ['asset names are hex-encoded in the unit; decimals are unknown (amounts are raw)'] };
  }
  async getToken(id: string): Promise<Token> {
    const o = strictObj(await this.get(`/assets/${id}`, 'asset'));
    const m = asObj(o.metadata);
    const dec = toInt(m.decimals);
    const on = asObj(o.onchain_metadata);
    return {
      network: this.descriptor.networkId, id, standard: 'native-asset', symbol: str(m.ticker), name: str(m.name) ?? str(on.name), decimals: dec, totalSupply: o.quantity !== undefined ? amountFromRaw(BigInt(str(o.quantity)!), dec) : null, native: o,
    };
  }
  async getContract(address: string): Promise<Contract> {
    const a = await this.address(address);
    const isScript = a?.script === true;
    return { network: this.descriptor.networkId, address, kind: isScript ? 'script-address' : a ? 'payment-address' : 'unknown', isContract: isScript, codeSize: null, codeHash: null, standards: [], implementation: null, native: a };
  }
  private outputsTransfers(t: Transaction): Transfer[] {
    return (t.outputs ?? []).map((o, i) => ({
      network: this.descriptor.networkId, txHash: t.hash, index: `${o.index}.${i}`, kind: 'utxo-output' as const, from: null, to: o.address, asset: o.asset, amount: o.amount!, block: t.block, timestamp: t.timestamp, native: o,
    }));
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    const warnings = ['UTXO model: each item is one asset of one transaction output; there is no single sender'];
    if (q.txHash) return { items: this.outputsTransfers(await this.getTransaction(q.txHash)), nextCursor: null, warnings };
    if (q.address) {
      const limit = clampLimit(q.limit, 5, 10);
      const page = Number(cursorDecode(q.cursor)?.page ?? 1);
      const rows = asArr(await this.get(`/addresses/${q.address}/transactions`, 'address history', { count: limit, page, order: 'desc' }));
      const items: Transfer[] = [];
      for (const r of rows) {
        const t = await this.getTransaction(String(asObj(r).tx_hash));
        items.push(...this.outputsTransfers(t).filter((x) => x.to === q.address && (!q.asset || x.asset.id === q.asset)));
      }
      return { items, nextCursor: rows.length === limit ? cursorEncode({ page: page + 1 }) : null, warnings: [...warnings, 'outputs paying this address in the inspected transactions (capped per request)'] };
    }
    throw new ChainIntelError('invalid_input', 'provide txHash or address', { network: this.descriptor.networkId });
  }
  async getNfts(address: string, q: PageQuery): Promise<Page<Nft>> {
    const a = await this.address(address);
    const cand = (a ? asArr(a.amount) : []).filter((x: any) => x.unit !== 'lovelace');
    const limit = clampLimit(q.limit, 10, 25);
    const off = Number(cursorDecode(q.cursor)?.offset ?? 0);
    const items: Nft[] = [];
    for (const x of cand.slice(off, off + limit)) {
      const as = strictObj(await this.get(`/assets/${String(x.unit)}`, 'asset').catch(() => null));
      if (str(as.quantity) !== '1') continue;
      items.push(this.nftOf(as, address));
    }
    return { items, nextCursor: off + limit < cand.length ? cursorEncode({ offset: off + limit }) : null, warnings: ['only assets with total supply 1 are NFTs; each candidate costs one lookup, so pages are small'] };
  }
  private nftOf(as: any, owner: string | null): Nft {
    const on = asObj(as.onchain_metadata);
    return { network: this.descriptor.networkId, collection: str(as.policy_id), tokenId: String(as.asset), standard: str(as.onchain_metadata_standard) ?? 'cip25', owner, uri: str(on.image), balance: null, native: as };
  }
  async getNft(_collection: string, tokenId: string): Promise<Nft> {
    const as = strictObj(await this.get(`/assets/${tokenId}`, 'asset'));
    if (!as.asset) throw notFound(this.descriptor, 'asset');
    return this.nftOf(as, null);
  }
  async getFees(): Promise<FeeEstimate> {
    const p = strictObj(await this.get('/epochs/latest/parameters', 'protocol parameters'));
    const a = str(p.min_fee_a);
    const b = str(p.min_fee_b);
    if (a === null || b === null) throw new ChainIntelError('data_inconsistent', 'protocol parameters lack min_fee_a/min_fee_b', { network: this.descriptor.networkId });
    return {
      network: this.descriptor.networkId, model: 'linear-size-fee', asOf: str(p.epoch), tiers: [{ label: 'standard', price: amountFromRaw(BigInt(a), LOVELACE), unit: 'byte' }],
      parameters: { constantFee: amountFromRaw(BigInt(b), LOVELACE), ...(p.coins_per_utxo_size !== undefined ? { coinsPerUtxoByte: amountFromRaw(BigInt(str(p.coins_per_utxo_size)!), LOVELACE) } : {}) }, native: p,
    };
  }
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    const limit = clampLimit(q.limit, 25, 100);
    const page = Number(cursorDecode(q.cursor)?.page ?? 1);
    let rows: any[];
    try {
      rows = asArr(await this.get(`/addresses/${address}/transactions`, 'address history', { count: limit, page, order: 'desc' }));
    } catch (e) {
      if (e instanceof ChainIntelError && e.code === 'not_found') return { items: [], nextCursor: null, warnings: ['address has no transactions'] };
      throw e;
    }
    const items: TransactionSummary[] = rows.map((r) => ({
      network: this.descriptor.networkId, hash: String(r.tx_hash), status: 'success', block: { number: str(r.block_height), hash: null }, timestamp: r.block_time !== undefined ? tsFromSeconds(str(r.block_time)!) : null, cursor: null, native: r,
    }));
    return { items, nextCursor: rows.length === limit ? cursorEncode({ page: page + 1 }) : null, warnings: ['status "success" means included on-chain; a transaction with failed script validation is reported by getTransaction (valid_contract=false)'] };
  }
}
