import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, AssetRef, Balance, Block, BlockRef, FeeEstimate, Finality, NetworkDescriptor, Nft, Page, PageQuery, Token, Transaction, TransactionSummary, Transfer, TransferQuery, Wallet,
} from '../model/types.ts';
import { amountFromDecimal, amountFromRaw, type Amount } from '../model/amount.ts';
import type { EndpointPool } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, toInt } from '../util/json.ts';
import { tsFromRippleSeconds } from '../util/time.ts';
import { cursorDecode, cursorEncode, nativeRef, notFound } from './shared.ts';

const DROP = 6;
const currencyLabel = (c: string): string => {
  if (/^[0-9A-Fa-f]{40}$/.test(c)) {
    const t = Buffer.from(c, 'hex').toString('utf8').replace(/\0+$/, '');
    return /^[\x20-\x7e]+$/.test(t) ? t : c.toUpperCase();
  }
  return c;
};

export class XrplAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  /** 'live': validado contra nós REAIS da mainnet em 2026-12-22 (scripts/smoke-live.ts; evidência em docs/VERIFICACAO_AO_VIVO.md). */
  readonly verification = 'live' as const;
  private readonly pool: EndpointPool;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.pool = ctx.pool;
    const hist = P('account_tx depends on the server\'s retained ledger range (complete_ledgers); full history needs a full-history server');
    this.capabilities = matrix({
      block: S, transaction: S, wallet: S, balance: S,
      tokenBalances: P('trust-line (issued currency) balances; AMM LP tokens and MPTs are not covered'),
      token: P('issued currency supply = issuer obligations; no name/decimals metadata (decimal-native amounts, ~15-16 significant digits)'),
      contract: U('the XRP Ledger mainnet has no smart contracts'),
      transfers: P('Payment transactions only (using delivered_amount); other transaction types move value through metadata effects, which are not decoded'),
      nft: P('listing via account_nfts; single lookup via nft_info needs a Clio server', 'a Clio server for nft_info'),
      events: U('the XRP Ledger has no event log; effects are in transaction metadata (AffectedNodes), available in Transaction.native'),
      fees: S, history: hist, monitoring: monitoringFrom(S, hist),
    });
  }
  private async call(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const r = await this.pool.json('POST', '', { body: { method, params: [params] } });
    if (r.status >= 400) throw new ChainIntelError('upstream_error', `XRPL server returned ${r.status}`, { network: this.descriptor.networkId, retriable: false });
    const res = asObj(asObj(r.json).result);
    if (res.status === 'error') {
      const e = String(res.error ?? 'error');
      if (['actNotFound', 'txnNotFound', 'lgrNotFound', 'entryNotFound', 'objectNotFound'].includes(e)) throw Object.assign(notFound(this.descriptor, e), { xrplError: e });
      if (e === 'unknownCmd' || e === 'notSupported') throw new ChainIntelError('unsupported_feature', `this XRPL server does not support ${method}`, { network: this.descriptor.networkId });
      if (e === 'tooBusy' || e === 'slowDown') throw new ChainIntelError('rate_limited', 'XRPL server is busy', { network: this.descriptor.networkId, retriable: true });
      throw new ChainIntelError('upstream_error', `XRPL error: ${e}`, { network: this.descriptor.networkId, retriable: false });
    }
    return res;
  }
  private isMissing(e: unknown, code: string): boolean {
    return (e as { xrplError?: string }).xrplError === code;
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const info = asObj((await this.call('server_info')).info);
    const actual = info.network_id === undefined ? '0' : String(str(info.network_id));
    return { ok: expected === null || expected === actual, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    const info = asObj((await this.call('server_info')).info);
    const seq = str(asObj(info.validated_ledger).seq);
    if (!seq) throw new ChainIntelError('upstream_error', 'server has no validated ledger yet', { network: this.descriptor.networkId, retriable: true });
    return seq;
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    const sel = ref === 'latest' || ref === 'finalized' ? { ledger_index: 'validated' } : 'number' in ref ? { ledger_index: Number(ref.number) } : { ledger_hash: ref.hash };
    const r = await this.call('ledger', { ...sel, transactions: true, expand: false });
    const l = asObj(r.ledger);
    const txs = asArr(l.transactions).map(String);
    const validated = r.validated === true || sel.ledger_index === 'validated';
    return {
      network: this.descriptor.networkId, number: str(l.ledger_index), hash: str(l.ledger_hash) ?? str(r.ledger_hash), parentHash: str(l.parent_hash), timestamp: l.close_time !== undefined ? tsFromRippleSeconds(str(l.close_time)!) : null,
      transactionCount: txs.length, transactionHashes: txs, finality: validated ? 'finalized' : 'unconfirmed', native: r,
    };
  }
  private amount(a: any): { asset: AssetRef; amount: Amount } {
    if (typeof a === 'string' || typeof a === 'number' || (a && a.constructor?.name === 'RawNumber')) return { asset: nativeRef(this.descriptor), amount: amountFromRaw(BigInt(str(a)!), DROP) };
    const o = asObj(a);
    const cur = String(o.currency);
    return { asset: { kind: 'token', id: `${cur}.${String(o.issuer)}`, symbol: currencyLabel(cur), decimals: null, standard: 'issued-currency' }, amount: amountFromDecimal(o.value, null) };
  }
  private txFrom(r: any, meta?: any): Transaction {
    const m = asObj(meta ?? r.meta);
    const result = str(m.TransactionResult);
    const validated = r.validated === true;
    const status = !validated ? 'pending' : result === 'tesSUCCESS' ? 'success' : 'failed';
    const finality: Finality = validated ? 'finalized' : 'unconfirmed';
    const delivered = m.delivered_amount !== undefined && m.delivered_amount !== 'unavailable' ? m.delivered_amount : r.Amount;
    const val = r.TransactionType === 'Payment' && delivered !== undefined ? this.amount(delivered).amount : null;
    return {
      network: this.descriptor.networkId, hash: String(r.hash), status, nativeStatus: result, finality, block: r.ledger_index !== undefined ? { number: str(r.ledger_index), hash: str(r.ledger_hash) } : null,
      index: toInt(m.TransactionIndex), timestamp: r.date !== undefined ? tsFromRippleSeconds(str(r.date)!) : null, from: str(r.Account), to: str(r.Destination), value: val,
      fee: r.Fee !== undefined ? amountFromRaw(BigInt(str(r.Fee)!), DROP) : null, kind: str(r.TransactionType), native: r,
    };
  }
  async getTransaction(hash: string): Promise<Transaction> {
    return this.txFrom(await this.call('tx', { transaction: hash, binary: false }));
  }
  async getWallet(address: string): Promise<Wallet> {
    try {
      const r = await this.call('account_info', { account: address, ledger_index: 'validated' });
      const a = asObj(r.account_data);
      return { network: this.descriptor.networkId, address, exists: true, isContract: false, nativeBalance: amountFromRaw(BigInt(str(a.Balance) ?? '0'), DROP), sequence: str(a.Sequence), native: r };
    } catch (e) {
      if (this.isMissing(e, 'actNotFound')) return { network: this.descriptor.networkId, address, exists: false, isContract: false, nativeBalance: amountFromRaw(0n, DROP), sequence: null, native: null };
      throw e;
    }
  }
  private async lines(address: string, peer?: string, marker?: unknown, limit = 200): Promise<{ lines: any[]; marker: unknown; res: any }> {
    try {
      const r = await this.call('account_lines', { account: address, ledger_index: 'validated', limit, ...(peer ? { peer } : {}), ...(marker ? { marker } : {}) });
      return { lines: asArr(r.lines), marker: r.marker ?? null, res: r };
    } catch (e) {
      if (this.isMissing(e, 'actNotFound')) return { lines: [], marker: null, res: null };
      throw e;
    }
  }
  async getBalance(address: string, asset: AssetQuery = {}): Promise<Balance> {
    const net = this.descriptor.networkId;
    if (!asset.token) {
      const w = await this.getWallet(address);
      return { network: net, address, asset: nativeRef(this.descriptor), amount: w.nativeBalance!, atBlock: null, native: w.native };
    }
    const dot = asset.token.indexOf('.');
    if (dot < 1) throw new ChainIntelError('invalid_input', 'XRPL token id must be CURRENCY.rIssuer', { network: net });
    const cur = asset.token.slice(0, dot);
    const issuer = asset.token.slice(dot + 1);
    let marker: unknown = null;
    let bal: unknown = '0';
    const found: any[] = [];
    do {
      const p = await this.lines(address, issuer, marker);
      for (const l of p.lines) if (String(l.currency) === cur) { found.push(l); bal = l.balance; }
      marker = p.marker;
    } while (marker && found.length === 0);
    return { network: net, address, asset: { kind: 'token', id: asset.token, symbol: currencyLabel(cur), decimals: null, standard: 'issued-currency' }, amount: amountFromDecimal(bal as never, null), atBlock: null, native: found };
  }
  async getTokenBalances(address: string, o: PageQuery & { tokens?: string[] }): Promise<Page<Balance>> {
    const c = cursorDecode(o.cursor);
    const p = await this.lines(address, undefined, c?.marker, clampLimit(o.limit, 100, 400));
    const items: Balance[] = p.lines
      .filter((l) => !o.tokens || o.tokens.includes(`${String(l.currency)}.${String(l.account)}`))
      .map((l) => ({
        network: this.descriptor.networkId, address, asset: { kind: 'token' as const, id: `${String(l.currency)}.${String(l.account)}`, symbol: currencyLabel(String(l.currency)), decimals: null, standard: 'issued-currency' }, amount: amountFromDecimal(l.balance, null), atBlock: null, native: l,
      }));
    return { items, nextCursor: p.marker ? cursorEncode({ marker: p.marker as never }) : null, warnings: ['a negative balance is an obligation of this account as issuer, not a holding'] };
  }
  async getToken(id: string): Promise<Token> {
    const dot = id.indexOf('.');
    if (dot < 1) throw new ChainIntelError('invalid_input', 'XRPL token id must be CURRENCY.rIssuer', { network: this.descriptor.networkId });
    const cur = id.slice(0, dot);
    const issuer = id.slice(dot + 1);
    const r = await this.call('gateway_balances', { account: issuer, ledger_index: 'validated', strict: true });
    const obl = asObj(r.obligations);
    const supply = obl[cur];
    if (supply === undefined) throw notFound(this.descriptor, `issued currency ${cur} by ${issuer}`);
    return { network: this.descriptor.networkId, id, standard: 'issued-currency', symbol: currencyLabel(cur), name: null, decimals: null, totalSupply: amountFromDecimal(supply, null), native: r };
  }
  private transfersOf(tx: Transaction): Transfer[] {
    const r = asObj(tx.native);
    if (r.TransactionType !== 'Payment' || tx.status !== 'success' || tx.value === null) return [];
    const delivered = asObj(r.meta).delivered_amount !== undefined && asObj(r.meta).delivered_amount !== 'unavailable' ? asObj(r.meta).delivered_amount : r.Amount;
    const { asset, amount } = this.amount(delivered);
    return [{ network: this.descriptor.networkId, txHash: tx.hash, index: '0', kind: 'transfer', from: tx.from, to: tx.to, asset, amount, block: tx.block, timestamp: tx.timestamp, native: r }];
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    const warnings = ['Payment transactions only; amounts use delivered_amount (partial payments are reported as delivered)'];
    if (q.txHash) return { items: this.transfersOf(await this.getTransaction(q.txHash)), nextCursor: null, warnings };
    if (q.address) {
      const c = cursorDecode(q.cursor);
      const r = await this.call('account_tx', { account: q.address, ledger_index_min: -1, ledger_index_max: -1, limit: clampLimit(q.limit, 25, 100), forward: false, ...(c?.marker ? { marker: c.marker } : {}) });
      const items = asArr(r.transactions).flatMap((t) => {
        const o = asObj(t);
        const tx = this.txFrom({ ...asObj(o.tx), meta: o.meta, validated: o.validated }, o.meta);
        return this.transfersOf(tx).filter((x) => !q.asset || x.asset.id === q.asset);
      });
      return { items, nextCursor: r.marker ? cursorEncode({ marker: r.marker as never }) : null, warnings };
    }
    throw new ChainIntelError('invalid_input', 'provide txHash or address', { network: this.descriptor.networkId });
  }
  async getNfts(address: string, q: PageQuery): Promise<Page<Nft>> {
    const c = cursorDecode(q.cursor);
    let r: any;
    try {
      r = await this.call('account_nfts', { account: address, ledger_index: 'validated', limit: clampLimit(q.limit, 50, 400), ...(c?.marker ? { marker: c.marker } : {}) });
    } catch (e) {
      if (this.isMissing(e, 'actNotFound')) return { items: [], nextCursor: null, warnings: ['account does not exist'] };
      throw e;
    }
    const items: Nft[] = asArr(r.account_nfts).map((n) => ({
      network: this.descriptor.networkId, collection: `${str(n.Issuer)}:${str(n.NFTokenTaxon)}`, tokenId: String(n.NFTokenID), standard: 'xls-20', owner: address,
      uri: n.URI ? Buffer.from(String(n.URI), 'hex').toString('utf8') : null, balance: null, native: n,
    }));
    return { items, nextCursor: r.marker ? cursorEncode({ marker: r.marker as never }) : null, warnings: ['collection = Issuer:Taxon (XLS-20 has no collection contract)'] };
  }
  async getNft(_collection: string, tokenId: string): Promise<Nft> {
    const r = await this.call('nft_info', { nft_id: tokenId });
    return {
      network: this.descriptor.networkId, collection: `${str(r.issuer)}:${str(r.nft_taxon)}`, tokenId, standard: 'xls-20', owner: str(r.owner), uri: r.uri ? Buffer.from(String(r.uri), 'hex').toString('utf8') : null, balance: null, native: r,
    };
  }
  async getFees(): Promise<FeeEstimate> {
    const r = await this.call('fee');
    const d = asObj(r.drops);
    const a = (k: string): Amount => {
      if (d[k] === undefined) throw new ChainIntelError('data_inconsistent', `fee response lacks ${k}`, { network: this.descriptor.networkId });
      return amountFromRaw(BigInt(str(d[k])!), DROP);
    };
    return {
      network: this.descriptor.networkId, model: 'drops-per-transaction', asOf: str(r.ledger_current_index),
      tiers: [{ label: 'slow', price: a('minimum_fee'), unit: 'drop/tx' }, { label: 'standard', price: a('median_fee'), unit: 'drop/tx' }, { label: 'fast', price: a('open_ledger_fee'), unit: 'drop/tx' }],
      parameters: { baseFee: a('base_fee') }, native: r,
    };
  }
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    const c = cursorDecode(q.cursor);
    let r: any;
    try {
      r = await this.call('account_tx', { account: address, ledger_index_min: -1, ledger_index_max: -1, limit: clampLimit(q.limit, 25, 100), forward: false, ...(c?.marker ? { marker: c.marker } : {}) });
    } catch (e) {
      if (this.isMissing(e, 'actNotFound')) return { items: [], nextCursor: null, warnings: ['account does not exist'] };
      throw e;
    }
    const items: TransactionSummary[] = asArr(r.transactions).map((t) => {
      const o = asObj(t);
      const tx = asObj(o.tx);
      const res = str(asObj(o.meta).TransactionResult);
      return {
        network: this.descriptor.networkId, hash: String(tx.hash), status: o.validated !== true ? 'pending' : res === 'tesSUCCESS' ? 'success' : 'failed', block: { number: str(tx.ledger_index), hash: null },
        timestamp: tx.date !== undefined ? tsFromRippleSeconds(str(tx.date)!) : null, cursor: String(tx.hash), native: t,
      };
    });
    return { items, nextCursor: r.marker ? cursorEncode({ marker: r.marker as never }) : null, warnings: ['limited to the ledger range the server retains'] };
  }
}
