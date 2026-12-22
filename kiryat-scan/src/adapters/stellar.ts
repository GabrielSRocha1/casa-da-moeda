import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, AssetRef, Balance, Block, BlockRef, FeeEstimate, NetworkDescriptor, Page, PageQuery, Token, Transaction, TransactionSummary, Transfer, TransferQuery, Wallet,
} from '../model/types.ts';
import { amountFromDecimal, amountFromRaw, type Amount } from '../model/amount.ts';
import type { EndpointPool } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, toInt, strictObj } from '../util/json.ts';
import { tsFromIso } from '../util/time.ts';
import { getJson, nativeRef, notFound, tokenRef } from './shared.ts';

const DEC = 7;
const assetId = (o: any, prefix = ''): string | null => (str(o[`${prefix}asset_type`]) === 'native' ? null : `${String(o[`${prefix}asset_code`])}:${String(o[`${prefix}asset_issuer`])}`);

export class StellarAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  /** 'live': validado contra nós REAIS da mainnet em 2026-12-22 (scripts/smoke-live.ts; evidência em docs/VERIFICACAO_AO_VIVO.md). */
  readonly verification = 'live' as const;
  readonly notices = ['Stellar support targets Horizon (classic operations). Soroban smart contracts need a Soroban RPC adapter, which is not part of this version.'];
  private readonly pool: EndpointPool;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.pool = ctx.pool;
    this.capabilities = matrix({
      block: P('ledgers by sequence (or latest); lookup by ledger hash is not exposed; transaction hashes are not listed in the block'),
      transaction: S, wallet: S, balance: S,
      tokenBalances: P('trust-line balances (classic assets); liquidity-pool shares are skipped'),
      token: P('classic asset: trust-line supply and holder counts; no name/icon (those live in the issuer\'s stellar.toml)'),
      contract: U('classic Stellar has no contracts; Soroban contracts are not served by Horizon', 'a Soroban RPC adapter'),
      transfers: P('payment, path-payment and create-account operations; other operations that move value (offers, claimable balances, merges) are not decoded'),
      nft: U('Stellar has no NFT standard; one-unit assets cannot be told apart from other assets without the issuer\'s stellar.toml'),
      events: U('classic Stellar has no event log; Soroban contract events need a Soroban RPC adapter', 'a Soroban RPC adapter'),
      fees: S, history: S, monitoring: monitoringFrom(S, S),
    });
  }
  private get(path: string, what: string, q?: Record<string, string | number | undefined>) {
    return getJson(this.pool, this.descriptor, path, q, what);
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const actual = str(strictObj(await this.get('', 'root')).network_passphrase);
    return { ok: expected === null || expected === actual, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    const r = strictObj(await this.get('/ledgers', 'latest ledger', { order: 'desc', limit: 1 }));
    const n = str(asObj(asArr(asObj(r._embedded).records)[0]).sequence);
    if (n === null) throw new ChainIntelError('data_inconsistent', 'no ledger returned', { network: this.descriptor.networkId });
    return n;
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    if (typeof ref === 'object' && 'hash' in ref) throw new ChainIntelError('invalid_input', 'Stellar ledgers are addressed by sequence, not by hash', { network: this.descriptor.networkId });
    const seq = ref === 'latest' || ref === 'finalized' ? await this.getLatestBlockNumber() : ref.number;
    const l = strictObj(await this.get(`/ledgers/${seq}`, 'ledger'));
    const total = (toInt(l.successful_transaction_count) ?? 0) + (toInt(l.failed_transaction_count) ?? 0);
    return {
      network: this.descriptor.networkId, number: str(l.sequence), hash: str(l.hash), parentHash: str(l.prev_hash), timestamp: l.closed_at ? tsFromIso(String(l.closed_at)) : null,
      transactionCount: total, transactionHashes: null, finality: 'finalized', native: l,
    };
  }
  private asset(a: any, prefix = ''): AssetRef {
    const id = assetId(a, prefix);
    return id === null ? nativeRef(this.descriptor) : tokenRef(id, 'stellar-asset', String(a[`${prefix}asset_code`]), DEC);
  }
  private amount(v: unknown): Amount {
    return amountFromDecimal(v as never, DEC);
  }
  async getTransaction(hash: string): Promise<Transaction> {
    const [t, p] = await Promise.all([this.get(`/transactions/${hash}`, 'transaction'), this.get(`/transactions/${hash}/payments`, 'transaction payments', { limit: 200 }).catch(() => null)]);
    const o = asObj(t);
    const pays = asArr(asObj(asObj(p)._embedded).records).filter((r) => r.type === 'payment' || r.type === 'create_account');
    const only = pays.length === 1 ? asObj(pays[0]) : null;
    return {
      network: this.descriptor.networkId, hash, status: o.successful === true ? 'success' : o.successful === false ? 'failed' : 'unknown', nativeStatus: o.successful === false ? 'tx_failed' : 'tx_success', finality: 'finalized',
      block: { number: str(o.ledger), hash: null }, index: null, timestamp: o.created_at ? tsFromIso(String(o.created_at)) : null, from: str(o.source_account),
      to: only ? str(only.to) ?? str(only.account) : null, value: only && only.type === 'payment' && only.asset_type === 'native' ? this.amount(only.amount) : null, fee: o.fee_charged !== undefined ? amountFromRaw(BigInt(str(o.fee_charged)!), DEC) : null,
      kind: `${str(o.operation_count)} operation(s)`, native: { transaction: t, payments: p },
    };
  }
  async getWallet(address: string): Promise<Wallet> {
    try {
      const a = strictObj(await this.get(`/accounts/${address}`, 'account'));
      const nat = asArr(a.balances).find((b: any) => b.asset_type === 'native');
      return { network: this.descriptor.networkId, address, exists: true, isContract: false, nativeBalance: this.amount(asObj(nat).balance ?? '0'), sequence: str(a.sequence), native: a };
    } catch (e) {
      if (e instanceof ChainIntelError && e.code === 'not_found') return { network: this.descriptor.networkId, address, exists: false, isContract: false, nativeBalance: amountFromRaw(0n, DEC), sequence: null, native: null };
      throw e;
    }
  }
  private async balances(address: string): Promise<any[]> {
    try {
      return asArr(strictObj(await this.get(`/accounts/${address}`, 'account')).balances);
    } catch (e) {
      if (e instanceof ChainIntelError && e.code === 'not_found') return [];
      throw e;
    }
  }
  async getBalance(address: string, asset: AssetQuery = {}): Promise<Balance> {
    const list = await this.balances(address);
    const b = asset.token ? list.find((x: any) => assetId(x) === asset.token) : list.find((x: any) => x.asset_type === 'native');
    const ref: AssetRef = asset.token ? tokenRef(asset.token, 'stellar-asset', asset.token.split(':')[0] ?? null, DEC) : nativeRef(this.descriptor);
    const breakdown: Record<string, Amount> = {};
    if (b && b.selling_liabilities !== undefined) breakdown.sellingLiabilities = this.amount(b.selling_liabilities);
    if (b && b.buying_liabilities !== undefined) breakdown.buyingLiabilities = this.amount(b.buying_liabilities);
    return { network: this.descriptor.networkId, address, asset: ref, amount: this.amount(asObj(b).balance ?? '0'), ...(Object.keys(breakdown).length ? { breakdown } : {}), atBlock: null, native: b ?? null };
  }
  async getTokenBalances(address: string, o: PageQuery & { tokens?: string[] }): Promise<Page<Balance>> {
    const list = (await this.balances(address)).filter((b: any) => (b.asset_type === 'credit_alphanum4' || b.asset_type === 'credit_alphanum12') && (!o.tokens || o.tokens.includes(assetId(b)!)));
    const items: Balance[] = list.slice(0, clampLimit(o.limit, 100, 200)).map((b: any) => ({ network: this.descriptor.networkId, address, asset: this.asset(b), amount: this.amount(b.balance), atBlock: null, native: b }));
    return { items, nextCursor: null, warnings: ['the whole trust-line list is returned by Horizon in the account record; liquidity-pool shares are skipped'] };
  }
  async getToken(id: string): Promise<Token> {
    const [code, issuer] = id.split(':');
    if (!code || !issuer) throw new ChainIntelError('invalid_input', 'Stellar token id must be CODE:ISSUER', { network: this.descriptor.networkId });
    const r = strictObj(await this.get('/assets', 'asset', { asset_code: code, asset_issuer: issuer, limit: 1 }));
    const a = asArr(asObj(r._embedded).records)[0];
    if (!a) throw notFound(this.descriptor, 'asset');
    return { network: this.descriptor.networkId, id, standard: 'stellar-asset', symbol: code, name: null, decimals: DEC, totalSupply: this.amount(asObj(a).amount ?? '0'), native: a };
  }
  private paymentToTransfer(r: any): Transfer | null {
    const net = this.descriptor.networkId;
    const base = { network: net, txHash: String(r.transaction_hash), index: String(r.id), kind: 'transfer' as const, block: null, timestamp: r.created_at ? tsFromIso(String(r.created_at)) : null, native: r };
    if (r.transaction_successful === false) return null;
    if (r.type === 'payment') return { ...base, from: str(r.from), to: str(r.to), asset: this.asset(r), amount: this.amount(r.amount) };
    if (r.type === 'create_account') return { ...base, from: str(r.funder), to: str(r.account), asset: nativeRef(this.descriptor), amount: this.amount(r.starting_balance) };
    if (r.type === 'path_payment_strict_receive' || r.type === 'path_payment_strict_send') return { ...base, from: str(r.from), to: str(r.to), asset: this.asset(r), amount: this.amount(r.amount) };
    return null;
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    const warnings = ['payment, path-payment and create-account operations only; path payments report the amount received by the destination'];
    const path = q.txHash ? `/transactions/${q.txHash}/payments` : q.address ? `/accounts/${q.address}/payments` : null;
    if (!path) throw new ChainIntelError('invalid_input', 'provide txHash or address', { network: this.descriptor.networkId });
    const r = strictObj(await this.get(path, 'payments', { order: 'desc', limit: clampLimit(q.limit, 25, 200), ...(q.cursor ? { cursor: q.cursor } : {}), include_failed: 'false' }));
    const rows = asArr(asObj(r._embedded).records);
    const items = rows.map((x) => this.paymentToTransfer(x)).filter((x): x is Transfer => x !== null && (!q.asset || x.asset.id === q.asset));
    const last = rows[rows.length - 1];
    return { items, nextCursor: rows.length >= clampLimit(q.limit, 25, 200) && last ? String(last.paging_token) : null, warnings };
  }
  async getFees(): Promise<FeeEstimate> {
    const r = strictObj(await this.get('/fee_stats', 'fee stats'));
    const mf = asObj(r.max_fee);
    const a = (k: string): Amount => {
      if (mf[k] === undefined) throw new ChainIntelError('data_inconsistent', `fee_stats lacks max_fee.${k}`, { network: this.descriptor.networkId });
      return amountFromRaw(BigInt(str(mf[k])!), DEC);
    };
    return {
      network: this.descriptor.networkId, model: 'fee-bid-percentiles', asOf: str(r.last_ledger), tiers: [{ label: 'slow', price: a('p50'), unit: 'stroop/operation' }, { label: 'standard', price: a('p90'), unit: 'stroop/operation' }, { label: 'fast', price: a('p99'), unit: 'stroop/operation' }],
      parameters: { baseFee: amountFromRaw(BigInt(str(r.last_ledger_base_fee) ?? '100'), DEC) }, native: r,
    };
  }
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    const limit = clampLimit(q.limit, 25, 200);
    let r: any;
    try {
      r = strictObj(await this.get(`/accounts/${address}/transactions`, 'address history', { order: 'desc', limit, include_failed: 'true', ...(q.cursor ? { cursor: q.cursor } : {}) }));
    } catch (e) {
      if (e instanceof ChainIntelError && e.code === 'not_found') return { items: [], nextCursor: null, warnings: ['account does not exist'] };
      throw e;
    }
    const rows = asArr(asObj(r._embedded).records);
    const items: TransactionSummary[] = rows.map((t) => ({
      network: this.descriptor.networkId, hash: String(t.hash), status: t.successful === true ? 'success' : 'failed', block: { number: str(t.ledger), hash: null }, timestamp: t.created_at ? tsFromIso(String(t.created_at)) : null, cursor: str(t.paging_token), native: t,
    }));
    return { items, nextCursor: rows.length === limit ? str(rows[rows.length - 1].paging_token) : null, warnings: [] };
  }
}
