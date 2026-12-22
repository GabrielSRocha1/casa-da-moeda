import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, Balance, Block, BlockRef, ChainEvent, Contract, EventQuery, FeeEstimate, NetworkDescriptor, Page, PageQuery, Token, Transaction, TransactionSummary, Transfer, TransferQuery, Wallet,
} from '../model/types.ts';
import { amountFromRaw } from '../model/amount.ts';
import type { EndpointPool } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, toInt, strictObj } from '../util/json.ts';
import { tsFromMicros } from '../util/time.ts';
import { cursorDecode, cursorEncode, getJson, nativeRef, notFound, postJson, tokenRef } from './shared.ts';

const OCTA = 8;
const APT_COIN = '0x1::aptos_coin::AptosCoin';
const isCoinType = (s: string): boolean => s.includes('::');

export class AptosAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  /** 'live': validado contra nós REAIS da mainnet em 2026-12-22 (scripts/smoke-live.ts; evidência em docs/VERIFICACAO_AO_VIVO.md). */
  readonly verification = 'live' as const;
  private readonly pool: EndpointPool;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.pool = ctx.pool;
    const hist = P('only transactions SENT by the account (account-sequence based); incoming transfers need the Indexer');
    this.capabilities = matrix({
      block: P('lookup by height (or latest); lookup by block hash is not exposed; transactions are counted by version range, hashes are not listed'),
      transaction: S, wallet: S, balance: S,
      tokenBalances: P('balances of explicitly listed coin types / fungible-asset metadata addresses only; discovering holdings needs the Indexer', 'Aptos Indexer (GraphQL)'),
      token: P('coin types (CoinInfo) and fungible-asset metadata; supply may be absent for assets with concurrent supply'),
      contract: P('account modules (bytecode size and exposed ABI present in native); no verified source'),
      transfers: P('derived from the transaction payload of well-known transfer entry functions (kind "payload-derived"); events-based and incoming transfers need the Indexer', 'Aptos Indexer (GraphQL)'),
      nft: U('digital assets (NFTs) are only queryable through the Indexer', 'Aptos Indexer (GraphQL)'),
      events: P('events of a transaction, or of an account event handle (native: {eventHandle, field})'),
      fees: S, history: hist, monitoring: monitoringFrom(S, hist),
    });
  }
  private get(path: string, what: string, q?: Record<string, string | number | undefined>) {
    return getJson(this.pool, this.descriptor, path, q, what);
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const actual = str(strictObj(await this.get('', 'ledger info')).chain_id);
    return { ok: expected === null || expected === actual, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    const n = str(strictObj(await this.get('', 'ledger info')).block_height);
    if (n === null) throw new ChainIntelError('data_inconsistent', 'ledger info has no block_height', { network: this.descriptor.networkId });
    return n;
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    if (typeof ref === 'object' && 'hash' in ref) throw new ChainIntelError('invalid_input', 'Aptos blocks are addressed by height, not by hash', { network: this.descriptor.networkId });
    const h = ref === 'latest' || ref === 'finalized' ? await this.getLatestBlockNumber() : ref.number;
    const b = strictObj(await this.get(`/blocks/by_height/${h}`, 'block', { with_transactions: 'false' }));
    const first = str(b.first_version);
    const last = str(b.last_version);
    return {
      network: this.descriptor.networkId, number: str(b.block_height), hash: str(b.block_hash), parentHash: null, timestamp: b.block_timestamp !== undefined ? tsFromMicros(str(b.block_timestamp)!) : null,
      transactionCount: first !== null && last !== null ? Number(BigInt(last) - BigInt(first) + 1n) : null, transactionHashes: null, finality: 'finalized', native: b,
    };
  }
  private payloadTransfer(t: any): { to: string; amount: string; coin: string | null } | null {
    const p = asObj(t.payload);
    const fn = str(p.function);
    const args = asArr(p.arguments).map((a) => str(a));
    const ta = asArr(p.type_arguments).map(String);
    if ((fn === '0x1::aptos_account::transfer' || fn === '0x1::coin::transfer' || fn === '0x1::aptos_account::transfer_coins') && args.length >= 2 && args[0] && args[1]) {
      const coin = fn === '0x1::aptos_account::transfer' ? null : (ta[0] ?? null);
      return { to: args[0], amount: args[1], coin: coin === APT_COIN ? null : coin };
    }
    return null;
  }
  private async txOf(t: any): Promise<Transaction> {
    if (t.type === 'pending_transaction') {
      return { network: this.descriptor.networkId, hash: String(t.hash), status: 'pending', nativeStatus: 'pending', finality: 'pending', block: null, index: null, timestamp: null, from: str(t.sender), to: null, value: null, fee: null, kind: str(asObj(t.payload).function) ?? 'pending_transaction', native: t };
    }
    const version = str(t.version);
    let blk: { number: string | null; hash: string | null } | null = null;
    if (version !== null && t.type !== 'genesis_transaction') {
      const b = strictObj(await this.get(`/blocks/by_version/${version}`, 'block', { with_transactions: 'false' }).catch(() => null));
      blk = { number: str(b.block_height), hash: str(b.block_hash) };
    }
    const pt = this.payloadTransfer(t);
    const gas = t.gas_used !== undefined && t.gas_unit_price !== undefined ? BigInt(str(t.gas_used)!) * BigInt(str(t.gas_unit_price)!) : null;
    return {
      network: this.descriptor.networkId, hash: String(t.hash), status: t.success === true ? 'success' : t.success === false ? 'failed' : 'unknown', nativeStatus: str(t.vm_status), finality: 'finalized', block: blk, index: null,
      timestamp: t.timestamp !== undefined ? tsFromMicros(str(t.timestamp)!) : null, from: str(t.sender), to: pt?.to ?? null, value: pt && pt.coin === null ? amountFromRaw(BigInt(pt.amount), OCTA) : null,
      fee: gas !== null ? amountFromRaw(gas, OCTA) : null, kind: str(asObj(t.payload).function) ?? str(t.type), native: t,
    };
  }
  async getTransaction(hash: string): Promise<Transaction> {
    return this.txOf(strictObj(await this.get(`/transactions/by_hash/${hash}`, 'transaction')));
  }
  private async view(fn: string, typeArgs: string[], args: string[]): Promise<unknown[]> {
    const r = await postJson(this.pool, this.descriptor, '/view', { function: fn, type_arguments: typeArgs, arguments: args }, 'view function');
    return asArr(r);
  }
  async getWallet(address: string): Promise<Wallet> {
    let acc: any = null;
    try {
      acc = strictObj(await this.get(`/accounts/${address}`, 'account'));
    } catch (e) {
      if (!(e instanceof ChainIntelError && e.code === 'not_found')) throw e;
    }
    const bal = acc ? BigInt(String((await this.view('0x1::coin::balance', [APT_COIN], [address]))[0] ?? '0')) : 0n;
    let mods = 0;
    if (acc) mods = asArr(await this.get(`/accounts/${address}/modules`, 'modules', { limit: 1 }).catch(() => [])).length;
    return { network: this.descriptor.networkId, address, exists: acc !== null, isContract: acc !== null ? mods > 0 : false, nativeBalance: amountFromRaw(bal, OCTA), sequence: acc ? str(acc.sequence_number) : null, native: acc };
  }
  private async tokenMeta(id: string): Promise<{ decimals: number | null; symbol: string | null; name: string | null; supply: bigint | null; raw: unknown }> {
    if (isCoinType(id)) {
      const holder = id.split('::')[0]!;
      const r = strictObj(await this.get(`/accounts/${holder}/resource/0x1::coin::CoinInfo<${id}>`, 'coin info'));
      const d = asObj(r.data);
      const sup = str(asObj(asArr(asObj(asObj(asArr(asObj(d.supply).vec)[0]).integer).vec)[0]).value);
      return { decimals: toInt(d.decimals), symbol: str(d.symbol), name: str(d.name), supply: sup !== null && /^\d+$/.test(sup) ? BigInt(sup) : null, raw: r };
    }
    const r = strictObj(await this.get(`/accounts/${id}/resource/0x1::fungible_asset::Metadata`, 'fungible asset metadata'));
    const d = asObj(r.data);
    let supply: bigint | null = null;
    try {
      const v = (await this.view('0x1::fungible_asset::supply', ['0x1::fungible_asset::Metadata'], [id]))[0];
      const s = str(asArr(asObj(v).vec)[0]);
      supply = s !== null && /^\d+$/.test(s) ? BigInt(s) : null;
    } catch {
      supply = null;
    }
    return { decimals: toInt(d.decimals), symbol: str(d.symbol), name: str(d.name), supply, raw: r };
  }
  async getBalance(address: string, asset: AssetQuery = {}): Promise<Balance> {
    const net = this.descriptor.networkId;
    if (!asset.token || asset.token === APT_COIN) {
      const v = (await this.view('0x1::coin::balance', [APT_COIN], [address]))[0];
      return { network: net, address, asset: nativeRef(this.descriptor), amount: amountFromRaw(BigInt(String(v ?? '0')), OCTA), atBlock: null, native: v };
    }
    const id = asset.token;
    const m = await this.tokenMeta(id);
    const v = isCoinType(id)
      ? (await this.view('0x1::coin::balance', [id], [address]))[0]
      : (await this.view('0x1::primary_fungible_store::balance', ['0x1::fungible_asset::Metadata'], [address, id]))[0];
    return { network: net, address, asset: tokenRef(id, isCoinType(id) ? 'coin' : 'fungible-asset', m.symbol, m.decimals), amount: amountFromRaw(BigInt(String(v ?? '0')), m.decimals), atBlock: null, native: v };
  }
  async getTokenBalances(address: string, o: PageQuery & { tokens?: string[] }): Promise<Page<Balance>> {
    if (!o.tokens?.length) throw new ChainIntelError('unsupported_feature', 'discovering all holdings of an account needs the Aptos Indexer; the node API only reads explicitly listed tokens (tokens: [...])', { network: this.descriptor.networkId });
    const items: Balance[] = [];
    for (const t of o.tokens) items.push(await this.getBalance(address, { token: t }));
    return { items, nextCursor: null, warnings: [] };
  }
  async getToken(id: string): Promise<Token> {
    const m = await this.tokenMeta(id);
    return { network: this.descriptor.networkId, id, standard: isCoinType(id) ? 'coin' : 'fungible-asset', symbol: m.symbol, name: m.name, decimals: m.decimals, totalSupply: m.supply !== null ? amountFromRaw(m.supply, m.decimals) : null, native: m.raw };
  }
  async getContract(address: string): Promise<Contract> {
    const mods = asArr(await this.get(`/accounts/${address}/modules`, 'modules'));
    const size = mods.reduce((s: number, m: any) => s + (typeof m.bytecode === 'string' ? Math.max(0, (m.bytecode.length - 2) / 2) : 0), 0);
    return {
      network: this.descriptor.networkId, address, kind: mods.length ? 'account-with-modules' : 'account', isContract: mods.length > 0, codeSize: mods.length ? size : 0, codeHash: null, standards: mods.length ? ['move-modules'] : [], implementation: null,
      native: mods.map((m: any) => ({ name: asObj(m.abi).name, exposedFunctions: asArr(asObj(m.abi).exposed_functions).length })),
    };
  }
  private transfersFrom(txs: any[]): Transfer[] {
    const out: Transfer[] = [];
    for (const t of txs) {
      if (t.success !== true) continue;
      const pt = this.payloadTransfer(t);
      if (!pt) continue;
      out.push({
        network: this.descriptor.networkId, txHash: String(t.hash), index: '0', kind: 'payload-derived', from: str(t.sender), to: pt.to, asset: pt.coin === null ? nativeRef(this.descriptor) : tokenRef(pt.coin, 'coin', null, null),
        amount: amountFromRaw(BigInt(pt.amount), pt.coin === null ? OCTA : null), block: null, timestamp: t.timestamp !== undefined ? tsFromMicros(str(t.timestamp)!) : null, native: t,
      });
    }
    return out;
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    const warnings = ['derived from the payload of well-known transfer entry functions; transfers made by other contracts are not detected'];
    if (q.txHash) return { items: this.transfersFrom([strictObj(await this.get(`/transactions/by_hash/${q.txHash}`, 'transaction'))]), nextCursor: null, warnings };
    if (q.address) {
      const p = await this.sentPage(q.address, q.cursor, clampLimit(q.limit, 25, 100));
      return { items: this.transfersFrom(p.rows).filter((t) => !q.asset || t.asset.id === q.asset), nextCursor: p.next, warnings: [...warnings, 'outgoing transfers of this account only'] };
    }
    throw new ChainIntelError('invalid_input', 'provide txHash or address', { network: this.descriptor.networkId });
  }
  private async sentPage(address: string, cursor: string | undefined, limit: number): Promise<{ rows: any[]; next: string | null }> {
    const c = cursorDecode(cursor);
    const query = c ? { start: Number(c.start), limit: Number(c.limit) } : { limit };
    const rows = asArr(await this.get(`/accounts/${address}/transactions`, 'address history', query as never)).filter((t) => t.type === 'user_transaction');
    const seqs = rows.map((t) => Number(str(t.sequence_number)));
    const s0 = seqs.length ? Math.min(...seqs) : 0;
    const next = s0 > 0 ? cursorEncode({ start: Math.max(0, s0 - limit), limit: Math.min(limit, s0) }) : null;
    return { rows: rows.reverse(), next };
  }
  async getEvents(q: EventQuery): Promise<Page<ChainEvent>> {
    const net = this.descriptor.networkId;
    const mk = (e: any, hash: string | null, ts: ReturnType<typeof tsFromMicros>): ChainEvent => ({
      network: net, txHash: hash, index: str(e.sequence_number) ?? '0', emitter: str(asObj(e.guid).account_address), name: str(e.type), fields: asObj(e.data), block: null, timestamp: ts, native: e,
    });
    if (q.txHash) {
      const t = strictObj(await this.get(`/transactions/by_hash/${q.txHash}`, 'transaction'));
      const ts = t.timestamp !== undefined ? tsFromMicros(str(t.timestamp)!) : null;
      return { items: asArr(t.events).map((e) => mk(e, String(t.hash), ts)), nextCursor: null, warnings: [] };
    }
    const handle = str(q.native?.eventHandle);
    const field = str(q.native?.field);
    if (q.emitter && handle && field) {
      const rows = asArr(await this.get(`/accounts/${q.emitter}/events/${handle}/${field}`, 'events', { limit: clampLimit(q.limit, 25, 100) }));
      return { items: rows.map((e) => mk(e, null, null)), nextCursor: null, warnings: ['timestamps and transaction hashes are not part of handle events'] };
    }
    throw new ChainIntelError('invalid_input', 'provide txHash, or emitter with native {eventHandle, field}', { network: net });
  }
  async getFees(): Promise<FeeEstimate> {
    const r = strictObj(await this.get('/estimate_gas_price', 'gas price'));
    const a = (k: string) => {
      const v = str(r[k]);
      if (v === null) throw new ChainIntelError('data_inconsistent', `gas price response lacks ${k}`, { network: this.descriptor.networkId });
      return amountFromRaw(BigInt(v), OCTA);
    };
    return { network: this.descriptor.networkId, model: 'gas-unit-price', asOf: null, tiers: [{ label: 'slow', price: a('deprioritized_gas_estimate'), unit: 'gas-unit' }, { label: 'standard', price: a('gas_estimate'), unit: 'gas-unit' }, { label: 'fast', price: a('prioritized_gas_estimate'), unit: 'gas-unit' }], parameters: {}, native: r };
  }
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    const p = await this.sentPage(address, q.cursor, clampLimit(q.limit, 25, 100));
    const items: TransactionSummary[] = p.rows.map((t) => ({
      network: this.descriptor.networkId, hash: String(t.hash), status: t.success === true ? 'success' : 'failed', block: null, timestamp: t.timestamp !== undefined ? tsFromMicros(str(t.timestamp)!) : null, cursor: str(t.sequence_number), native: t,
    }));
    return { items, nextCursor: p.next, warnings: ['transactions sent by this account only (newest first)'] };
  }
}
