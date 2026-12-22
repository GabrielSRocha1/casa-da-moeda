import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, Balance, Block, BlockRef, Contract, Finality, NetworkDescriptor, Nft, Page, PageQuery, Token, Transaction, TransactionSummary, Transfer, TransferQuery, Wallet,
} from '../model/types.ts';
import { amountFromRaw } from '../model/amount.ts';
import type { EndpointPool } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, toInt, strictObj } from '../util/json.ts';
import { tsFromSeconds } from '../util/time.ts';
import { cursorDecode, cursorEncode, getJson, nativeRef, notFound, tokenRef } from './shared.ts';

const NANO = 9;
const MASTER_SHARD = '8000000000000000';
/** Normaliza endereço bruto devolvido pela API ("0:ABC…" → "0:abc…"); outros formatos ficam como vieram. */
const rawAddr = (a: unknown): string | null => {
  const s = str(a);
  if (s === null) return null;
  return /^-?\d+:[0-9a-fA-F]{64}$/.test(s) ? s.toLowerCase() : s;
};

export class TonAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  /** 'live': validado contra nós REAIS da mainnet em 2026-12-22 (scripts/smoke-live.ts; evidência em docs/VERIFICACAO_AO_VIVO.md). */
  readonly verification = 'live' as const;
  readonly notices = [
    'TON support targets the toncenter v3 indexer API and has the lowest confidence of all adapters: response shapes were written from its public documentation and could not be checked against a live server.',
    'A TON transaction is per account; a user action is a trace of several transactions. Transaction/Transfer items describe single transactions and messages, not whole traces.',
  ];
  private readonly pool: EndpointPool;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.pool = ctx.pool;
    const tx = P('single account transaction by hash; outgoing messages create further transactions that are not followed (no trace)');
    this.capabilities = matrix({
      block: P('masterchain blocks only (by seqno or latest); shard blocks and lookup by hash are not exposed'),
      transaction: tx,
      wallet: S, balance: S,
      tokenBalances: P('jetton wallets of the owner; decimals/symbol come from off-chain-capable jetton metadata and may be missing'),
      token: P('jetton master: supply, admin, mintable flag; name/symbol/decimals only when the metadata provides them'),
      contract: P('account state: status, code/data presence and hashes; no source or ABI'),
      transfers: P('jetton transfers by owner (indexer) and native value messages of a transaction; by-address native transfers are not listed', 'indexer trace API'),
      nft: P('NFT items by owner; single-item lookup by collection + index may be rejected by some indexers'),
      events: U('TON external-out messages and traces are not decoded into events', 'an indexer with a decoded actions/events API'),
      fees: U('TON fees depend on the specific message (size, gas, storage) and cannot be summarized as a network price', 'estimating a concrete message (not part of this read-only layer)'),
      history: S, monitoring: monitoringFrom(tx, S),
    });
  }
  private get(path: string, q: Record<string, string | number | undefined>, what: string) {
    return getJson(this.pool, this.descriptor, path, q, what);
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    if (expected === null) return { ok: true, expected: null, actual: null };
    const r = strictObj(await this.get('/masterchainInfo', {}, 'masterchain info'));
    const actual = str(asObj(r.first).root_hash);
    return { ok: actual === expected, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    const n = str(asObj(strictObj(await this.get('/masterchainInfo', {}, 'masterchain info')).last).seqno);
    if (n === null) throw new ChainIntelError('data_inconsistent', 'masterchainInfo has no seqno', { network: this.descriptor.networkId });
    return n;
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    if (typeof ref === 'object' && 'hash' in ref) throw new ChainIntelError('invalid_input', 'TON blocks are addressed by masterchain seqno here, not by hash', { network: this.descriptor.networkId });
    const seq = ref === 'latest' || ref === 'finalized' ? await this.getLatestBlockNumber() : ref.number;
    const r = strictObj(await this.get('/blocks', { workchain: -1, shard: MASTER_SHARD, seqno: seq, limit: 1 }, 'block'));
    const b = asObj(asArr(r.blocks)[0]);
    if (b.seqno === undefined) throw notFound(this.descriptor, 'block');
    return {
      network: this.descriptor.networkId, number: str(b.seqno), hash: str(b.root_hash), parentHash: null, timestamp: b.gen_utime !== undefined ? tsFromSeconds(str(b.gen_utime)!) : null,
      transactionCount: toInt(b.tx_count), transactionHashes: null, finality: 'finalized', native: b,
    };
  }
  private txOf(t: any): Transaction {
    const desc = asObj(t.description);
    const aborted = desc.aborted === true;
    const computeOk = asObj(desc.compute_ph).success;
    const actionOk = asObj(desc.action).success;
    const ok = !aborted && computeOk !== false && actionOk !== false;
    const inMsg = asObj(t.in_msg);
    const mined = t.mc_block_seqno !== undefined && t.mc_block_seqno !== null;
    const finality: Finality = mined ? 'finalized' : 'unconfirmed';
    return {
      network: this.descriptor.networkId, hash: Buffer.from(String(t.hash), /^[0-9a-f]{64}$/i.test(String(t.hash)) ? 'hex' : 'base64').toString('hex'), status: ok ? 'success' : 'failed',
      nativeStatus: aborted ? 'aborted' : computeOk === false ? `compute_failed:${str(asObj(desc.compute_ph).exit_code)}` : actionOk === false ? 'action_failed' : 'ok', finality,
      block: { number: str(t.mc_block_seqno), hash: null }, index: null, timestamp: t.now !== undefined ? tsFromSeconds(str(t.now)!) : null, from: rawAddr(inMsg.source), to: rawAddr(inMsg.destination) ?? rawAddr(t.account),
      value: inMsg.value !== undefined && inMsg.value !== null ? amountFromRaw(BigInt(str(inMsg.value)!), NANO) : null, fee: t.total_fees !== undefined ? amountFromRaw(BigInt(str(t.total_fees)!), NANO) : null, kind: 'account-transaction', native: t,
    };
  }
  async getTransaction(hash: string): Promise<Transaction> {
    const r = strictObj(await this.get('/transactions', { hash, limit: 1 }, 'transaction'));
    const t = asArr(r.transactions)[0];
    if (!t) throw notFound(this.descriptor, 'transaction');
    return { ...this.txOf(asObj(t)), hash };
  }
  async getWallet(address: string): Promise<Wallet> {
    const r = strictObj(await this.get('/addressInformation', { address, use_v2: 'false' }, 'address'));
    const st = str(r.status);
    return {
      network: this.descriptor.networkId, address, exists: st === null ? null : st !== 'nonexist', isContract: st === 'active' && r.code !== null && r.code !== undefined ? true : st === 'nonexist' || st === 'uninit' ? false : null,
      nativeBalance: amountFromRaw(BigInt(str(r.balance) ?? '0'), NANO), sequence: null, native: r,
    };
  }
  private async jettonWallets(owner: string, jetton?: string, offset = 0, limit = 50): Promise<any[]> {
    const r = strictObj(await this.get('/jetton/wallets', { owner_address: owner, ...(jetton ? { jetton_address: jetton } : {}), limit, offset }, 'jetton wallets'));
    return asArr(r.jetton_wallets);
  }
  private async jettonMaster(addr: string): Promise<any | null> {
    const r = strictObj(await this.get('/jetton/masters', { address: addr, limit: 1 }, 'jetton master'));
    return asArr(r.jetton_masters)[0] ?? null;
  }
  private decimalsOf(m: any | null): number | null {
    const d = toInt(asObj(asObj(m).jetton_content).decimals);
    return d !== null && d >= 0 && d <= 77 ? d : null;
  }
  async getBalance(address: string, asset: AssetQuery = {}): Promise<Balance> {
    const net = this.descriptor.networkId;
    if (!asset.token) {
      const w = await this.getWallet(address);
      return { network: net, address, asset: nativeRef(this.descriptor), amount: w.nativeBalance!, atBlock: null, native: w.native };
    }
    const ws = await this.jettonWallets(address, asset.token, 0, 10);
    const m = await this.jettonMaster(asset.token);
    const dec = this.decimalsOf(m);
    const total = ws.reduce((s, w) => s + BigInt(str(asObj(w).balance) ?? '0'), 0n);
    return { network: net, address, asset: tokenRef(asset.token, 'jetton', str(asObj(asObj(m).jetton_content).symbol), dec), amount: amountFromRaw(total, dec), atBlock: null, native: ws };
  }
  async getTokenBalances(address: string, o: PageQuery & { tokens?: string[] }): Promise<Page<Balance>> {
    const limit = clampLimit(o.limit, 50, 200);
    const off = Number(cursorDecode(o.cursor)?.offset ?? 0);
    const ws = await this.jettonWallets(address, undefined, off, limit);
    const items: Balance[] = ws
      .filter((w) => !o.tokens || o.tokens.includes(rawAddr(asObj(w).jetton) ?? ''))
      .map((w) => ({ network: this.descriptor.networkId, address, asset: tokenRef(rawAddr(asObj(w).jetton) ?? '', 'jetton', null, null), amount: amountFromRaw(BigInt(str(asObj(w).balance) ?? '0'), null), atBlock: null, native: w }));
    return { items, nextCursor: ws.length === limit ? cursorEncode({ offset: off + limit }) : null, warnings: ['jetton decimals are not resolved in bulk; amounts are raw (use getToken for decimals)'] };
  }
  async getToken(id: string): Promise<Token> {
    const m = strictObj(await this.jettonMaster(id));
    if (m.address === undefined) throw notFound(this.descriptor, 'jetton master');
    const c = asObj(m.jetton_content);
    const dec = this.decimalsOf(m);
    return { network: this.descriptor.networkId, id, standard: 'jetton', symbol: str(c.symbol), name: str(c.name), decimals: dec, totalSupply: m.total_supply !== undefined ? amountFromRaw(BigInt(str(m.total_supply)!), dec) : null, native: m };
  }
  async getContract(address: string): Promise<Contract> {
    const r = strictObj(await this.get('/addressInformation', { address, use_v2: 'false' }, 'address'));
    const code = str(r.code);
    const isC = str(r.status) === 'active' && code !== null && code.length > 0;
    return {
      network: this.descriptor.networkId, address, kind: isC ? 'smart-contract' : 'account', isContract: isC, codeSize: code ? Math.floor(Buffer.from(code, 'base64').length) : null, codeHash: null, standards: [], implementation: null,
      native: { ...r, code: code ? '[present]' : null, data: r.data ? '[present]' : null },
    };
  }
  private messagesAsTransfers(t: any): Transfer[] {
    const tx = this.txOf(t);
    if (tx.status !== 'success') return [];
    const out: Transfer[] = [];
    const msgs = [{ m: asObj(t.in_msg), i: 'in' }, ...asArr(t.out_msgs).map((m, i) => ({ m: asObj(m), i: `out${i}` }))];
    for (const { m, i } of msgs) {
      if (m.value === undefined || m.value === null || BigInt(str(m.value)!) === 0n || !m.destination) continue;
      out.push({ network: this.descriptor.networkId, txHash: tx.hash, index: i, kind: 'transfer', from: rawAddr(m.source), to: rawAddr(m.destination), asset: nativeRef(this.descriptor), amount: amountFromRaw(BigInt(str(m.value)!), NANO), block: tx.block, timestamp: tx.timestamp, native: m });
    }
    return out;
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    if (q.txHash) {
      const r = strictObj(await this.get('/transactions', { hash: q.txHash, limit: 1 }, 'transaction'));
      const t = asArr(r.transactions)[0];
      if (!t) throw notFound(this.descriptor, 'transaction');
      return { items: this.messagesAsTransfers(asObj(t)).map((x) => ({ ...x, txHash: q.txHash! })), nextCursor: null, warnings: ['value-carrying messages of this transaction only; jetton transfers appear as separate message/transactions'] };
    }
    if (q.address) {
      const limit = clampLimit(q.limit, 25, 100);
      const off = Number(cursorDecode(q.cursor)?.offset ?? 0);
      const r = strictObj(await this.get('/jetton/transfers', { owner_address: q.address, limit, offset: off, sort: 'desc', ...(q.asset ? { jetton_master: q.asset } : {}) }, 'jetton transfers'));
      const rows = asArr(r.jetton_transfers);
      const items: Transfer[] = rows.map((t) => ({
        network: this.descriptor.networkId, txHash: String(t.transaction_hash), index: String(t.transaction_lt ?? '0'), kind: 'transfer', from: rawAddr(t.source), to: rawAddr(t.destination),
        asset: tokenRef(rawAddr(t.jetton_master) ?? '', 'jetton', null, null), amount: amountFromRaw(BigInt(str(t.amount) ?? '0'), null), block: null, timestamp: t.transaction_now !== undefined ? tsFromSeconds(str(t.transaction_now)!) : null, native: t,
      }));
      return { items, nextCursor: rows.length === limit ? cursorEncode({ offset: off + limit }) : null, warnings: ['jetton transfers only; amounts are raw (decimals not resolved)'] };
    }
    throw new ChainIntelError('invalid_input', 'provide txHash or address', { network: this.descriptor.networkId });
  }
  async getNfts(address: string, q: PageQuery): Promise<Page<Nft>> {
    const limit = clampLimit(q.limit, 25, 100);
    const off = Number(cursorDecode(q.cursor)?.offset ?? 0);
    const r = strictObj(await this.get('/nft/items', { owner_address: address, limit, offset: off }, 'NFT items'));
    const rows = asArr(r.nft_items);
    const items: Nft[] = rows.map((n) => this.nft(n));
    return { items, nextCursor: rows.length === limit ? cursorEncode({ offset: off + limit }) : null, warnings: [] };
  }
  private nft(n: any): Nft {
    return { network: this.descriptor.networkId, collection: rawAddr(n.collection_address), tokenId: String(n.index ?? n.address), standard: 'ton-nft', owner: rawAddr(n.owner_address), uri: str(asObj(n.content).uri), balance: null, native: n };
  }
  async getNft(collection: string, tokenId: string): Promise<Nft> {
    const r = strictObj(await this.get('/nft/items', { collection_address: collection, index: tokenId, limit: 1 }, 'NFT item'));
    const n = asArr(r.nft_items)[0];
    if (!n) throw notFound(this.descriptor, 'NFT');
    return this.nft(n);
  }
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    const limit = clampLimit(q.limit, 25, 100);
    const off = Number(cursorDecode(q.cursor)?.offset ?? 0);
    const r = strictObj(await this.get('/transactions', { account: address, limit, offset: off, sort: 'desc' }, 'address history'));
    const rows = asArr(r.transactions);
    const items: TransactionSummary[] = rows.map((t) => {
      const tx = this.txOf(asObj(t));
      return { network: this.descriptor.networkId, hash: tx.hash, status: tx.status, block: tx.block, timestamp: tx.timestamp, cursor: null, native: t };
    });
    return { items, nextCursor: rows.length === limit ? cursorEncode({ offset: off + limit }) : null, warnings: ['one item per account transaction (not per user action)'] };
  }
}
