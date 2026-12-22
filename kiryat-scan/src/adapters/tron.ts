import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, Balance, Block, BlockRef, ChainEvent, Contract, EventQuery, FeeEstimate, Finality, NetworkDescriptor, Nft, Page, PageQuery, Token, Transaction, TransactionSummary, Transfer, TransferQuery, Wallet,
} from '../model/types.ts';
import { amountFromRaw } from '../model/amount.ts';
import type { EndpointPool } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, toInt, strictObj } from '../util/json.ts';
import { tsFromMillis } from '../util/time.ts';
import { base58CheckDecode, bytesToHex } from '../util/codecs.ts';
import { tronHexToBase58 } from '../core/codecs.ts';
import { cursorDecode, cursorEncode, getJson, nativeRef, notFound, postJson, tokenRef } from './shared.ts';

const SUN = 6;
const TRANSFER_TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export interface TronOptions {
  /** O endpoint expõe a API v1 do TronGrid (histórico, TRC-20 por endereço, eventos)? Padrão: false. */
  tronGrid?: boolean;
}

const hexOf = (b58: string): string => bytesToHex(base58CheckDecode(b58)!).slice(2); // 20 bytes sem o prefixo 0x41
const pad = (h: string): string => h.toLowerCase().padStart(64, '0');
const fromLogAddr = (h: string): string => tronHexToBase58('41' + h.replace(/^0x/, '').slice(-40));

export class TronAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  /** 'live': validado contra nós REAIS da mainnet em 2026-12-22 (scripts/smoke-live.ts; evidência em docs/VERIFICACAO_AO_VIVO.md). */
  readonly verification = 'live' as const;
  private readonly pool: EndpointPool;
  private readonly grid: boolean;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.pool = ctx.pool;
    this.grid = (ctx.options as TronOptions).tronGrid === true;
    const g = this.grid;
    const needGrid = 'an endpoint exposing the TronGrid v1 API: set options.tronGrid = true';
    const hist = g ? P('normal (non-token) transactions via TronGrid v1; retention and completeness depend on that service') : U('the full-node HTTP API cannot list an address\'s transactions', needGrid);
    const tx = S;
    this.capabilities = matrix({
      block: S, transaction: tx, wallet: S, balance: S,
      tokenBalances: g ? P('TRC-20 balances reported by TronGrid; TRC-10 and TRC-721 holdings are not included') : P('TRC-20 balance of explicitly listed contracts only (eth_call-style constant call)', needGrid),
      token: P('TRC-20 only (name/symbol/decimals/totalSupply by constant call); TRC-10 tokens are not covered'),
      contract: P('contract record from the node (bytecode presence/size, ABI presence); no source verification'),
      transfers: g ? P('native/TRC-10 top-level values and TRC-20 Transfer logs; by-address uses TronGrid TRC-20 history; internal transfers are not included') : P('single-transaction decoding (native value, TRC-20 logs); no address queries', needGrid),
      nft: P('single-item lookup on TRC-721 contracts (ownerOf/tokenURI); wallet listings need an indexer', 'an NFT indexer'),
      events: g ? P('transaction logs from the node; contract-wide event queries via TronGrid; events are returned raw (topics/data)') : P('logs of one transaction only (raw topics/data)', needGrid),
      fees: P('network energy and bandwidth prices from chain parameters; a transaction\'s actual cost depends on staking/energy'),
      history: hist, monitoring: monitoringFrom(tx, hist),
    });
  }
  private post(path: string, body: unknown, what: string) {
    return postJson(this.pool, this.descriptor, path, body, what);
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    if (expected === null) return { ok: true, expected: null, actual: null };
    const b = strictObj(await this.post('/wallet/getblockbynum', { num: 0 }, 'genesis block'));
    const actual = str(b.blockID);
    return { ok: actual !== null && actual.toLowerCase() === expected.toLowerCase(), expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    const b = strictObj(await this.post('/wallet/getnowblock', {}, 'latest block'));
    const n = str(asObj(asObj(b.block_header).raw_data).number);
    if (n === null) throw new ChainIntelError('data_inconsistent', 'latest block has no number', { network: this.descriptor.networkId });
    return n;
  }
  private async solidified(): Promise<bigint | null> {
    try {
      const b = strictObj(await this.post('/walletsolidity/getnowblock', {}, 'solidified block'));
      const n = str(asObj(asObj(b.block_header).raw_data).number);
      return n === null ? null : BigInt(n);
    } catch (e) {
      if (e instanceof ChainIntelError && e.retriable) return null;
      return null;
    }
  }
  private finalityOf(n: bigint | null, sol: bigint | null): Finality {
    if (n === null) return 'pending';
    if (sol === null) return 'unknown';
    return n <= sol ? 'finalized' : 'unconfirmed';
  }
  private blockOf(b: any, sol: bigint | null): Block {
    const raw = asObj(asObj(b.block_header).raw_data);
    const n = str(raw.number) ?? '0'; // o bloco gênese omite "number" (zero)
    const txs = asArr(b.transactions).map((t) => String(asObj(t).txID));
    return {
      network: this.descriptor.networkId, number: n, hash: str(b.blockID), parentHash: str(raw.parentHash), timestamp: raw.timestamp !== undefined ? tsFromMillis(str(raw.timestamp)!) : null,
      transactionCount: txs.length, transactionHashes: txs, finality: this.finalityOf(BigInt(n), sol), native: b,
    };
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    const sol = await this.solidified();
    let b: any;
    if (ref === 'latest') b = await this.post('/wallet/getnowblock', {}, 'block');
    else if (ref === 'finalized') {
      if (sol === null) throw new ChainIntelError('upstream_error', 'node does not expose a solidified block', { network: this.descriptor.networkId });
      b = await this.post('/wallet/getblockbynum', { num: Number(sol) }, 'block');
    } else if ('number' in ref) b = await this.post('/wallet/getblockbynum', { num: Number(ref.number) }, 'block');
    else b = await this.post('/wallet/getblockbyid', { value: ref.hash }, 'block');
    if (!asObj(b).blockID) throw notFound(this.descriptor, 'block');
    return this.blockOf(asObj(b), sol);
  }
  private async tx(hash: string): Promise<{ tx: any; info: any }> {
    const [tx, info] = await Promise.all([this.post('/wallet/gettransactionbyid', { value: hash, visible: true }, 'transaction'), this.post('/wallet/gettransactioninfobyid', { value: hash }, 'transaction info')]);
    if (!asObj(tx).txID) throw notFound(this.descriptor, 'transaction');
    return { tx: asObj(tx), info: asObj(info) };
  }
  async getTransaction(hash: string): Promise<Transaction> {
    const { tx, info } = await this.tx(hash);
    const contract = asObj(asArr(asObj(tx.raw_data).contract)[0]);
    const v = asObj(asObj(contract.parameter).value);
    const mined = info.blockNumber !== undefined;
    const ret = str(asObj(asArr(tx.ret)[0]).contractRet);
    const status = !mined ? 'pending' : ret === 'SUCCESS' || (ret === null && str(asObj(info.receipt).result) !== 'REVERT') ? 'success' : 'failed';
    const sol = mined ? await this.solidified() : null;
    const isNative = contract.type === 'TransferContract';
    return {
      network: this.descriptor.networkId, hash, status, nativeStatus: ret ?? str(asObj(info.receipt).result), finality: this.finalityOf(mined ? BigInt(str(info.blockNumber)!) : null, sol),
      block: mined ? { number: str(info.blockNumber), hash: null } : null, index: null, timestamp: info.blockTimeStamp !== undefined ? tsFromMillis(str(info.blockTimeStamp)!) : null,
      from: str(v.owner_address), to: isNative ? str(v.to_address) : str(v.contract_address) ?? str(v.to_address), value: isNative ? amountFromRaw(BigInt(str(v.amount) ?? '0'), SUN) : v.call_value !== undefined ? amountFromRaw(BigInt(str(v.call_value)!), SUN) : null,
      fee: info.fee !== undefined ? amountFromRaw(BigInt(str(info.fee)!), SUN) : mined ? amountFromRaw(0n, SUN) : null, kind: str(contract.type), native: { transaction: tx, info },
    };
  }
  async getWallet(address: string): Promise<Wallet> {
    const [acc, ct] = await Promise.all([this.post('/wallet/getaccount', { address, visible: true }, 'account'), this.post('/wallet/getcontract', { value: address, visible: true }, 'contract')]);
    const a = asObj(acc);
    const exists = a.address !== undefined || a.balance !== undefined;
    const isContract = asObj(ct).contract_address !== undefined || asObj(ct).bytecode !== undefined;
    return { network: this.descriptor.networkId, address, exists: exists || isContract, isContract, nativeBalance: amountFromRaw(BigInt(str(a.balance) ?? '0'), SUN), sequence: null, native: { account: acc, contract: isContract } };
  }
  private async constant(contract: string, selector: string, param: string, owner?: string): Promise<string | null> {
    const r = strictObj(await this.post('/wallet/triggerconstantcontract', { owner_address: owner ?? contract, contract_address: contract, function_selector: selector, parameter: param, visible: true }, 'constant call'));
    if (asObj(r.result).result !== true) return null;
    const out = asArr(r.constant_result)[0];
    return typeof out === 'string' && out.length > 0 ? out : null;
  }
  private async meta(token: string): Promise<{ decimals: number | null; symbol: string | null; name: string | null }> {
    const [d, s, n] = await Promise.all([this.constant(token, 'decimals()', ''), this.constant(token, 'symbol()', ''), this.constant(token, 'name()', '')]);
    return { decimals: d && /^[0-9a-f]{64}$/i.test(d) && BigInt('0x' + d) <= 77n ? Number(BigInt('0x' + d)) : null, symbol: abiString(s), name: abiString(n) };
  }
  async getBalance(address: string, asset: AssetQuery = {}): Promise<Balance> {
    const net = this.descriptor.networkId;
    if (!asset.token) {
      const a = strictObj(await this.post('/wallet/getaccount', { address, visible: true }, 'account'));
      return { network: net, address, asset: nativeRef(this.descriptor), amount: amountFromRaw(BigInt(str(a.balance) ?? '0'), SUN), atBlock: null, native: a };
    }
    const r = await this.constant(asset.token, 'balanceOf(address)', pad(hexOf(address)), address);
    if (!r || !/^[0-9a-f]{64}$/i.test(r)) throw new ChainIntelError('invalid_input', `${asset.token} does not implement TRC-20 balanceOf`, { network: net });
    const m = await this.meta(asset.token);
    return { network: net, address, asset: tokenRef(asset.token, 'trc20', m.symbol, m.decimals), amount: amountFromRaw(BigInt('0x' + r), m.decimals), atBlock: null, native: r };
  }
  async getTokenBalances(address: string, o: PageQuery & { tokens?: string[] }): Promise<Page<Balance>> {
    const net = this.descriptor.networkId;
    let list = o.tokens;
    const warnings: string[] = [];
    if (!list) {
      if (!this.grid) throw new ChainIntelError('unsupported_feature', 'discovering all tokens of an account needs TronGrid; without it only explicitly listed tokens are read (tokens: [...])', { network: net });
      const r = strictObj(await getJson(this.pool, this.descriptor, `/v1/accounts/${address}`, undefined, 'account'));
      const first = asObj(asArr(r.data)[0]);
      list = asArr(first.trc20).flatMap((m) => Object.keys(asObj(m)));
      warnings.push('TRC-20 only; list comes from TronGrid');
    }
    const items: Balance[] = [];
    for (const t of list.slice(0, clampLimit(o.limit, 50, 200))) {
      try {
        items.push(await this.getBalance(address, { token: t }));
      } catch (e) {
        if (e instanceof ChainIntelError && e.code === 'invalid_input') warnings.push(`${t}: not a TRC-20 token`);
        else throw e;
      }
    }
    return { items, nextCursor: null, warnings };
  }
  async getToken(id: string): Promise<Token> {
    const [m, sup] = await Promise.all([this.meta(id), this.constant(id, 'totalSupply()', '')]);
    if (m.decimals === null && m.symbol === null && sup === null) throw notFound(this.descriptor, 'TRC-20 token');
    return {
      network: this.descriptor.networkId, id, standard: 'trc20', symbol: m.symbol, name: m.name, decimals: m.decimals, totalSupply: sup && /^[0-9a-f]{64}$/i.test(sup) ? amountFromRaw(BigInt('0x' + sup), m.decimals) : null, native: { totalSupply: sup },
    };
  }
  async getContract(address: string): Promise<Contract> {
    const c = strictObj(await this.post('/wallet/getcontract', { value: address, visible: true }, 'contract'));
    const net = this.descriptor.networkId;
    if (c.contract_address === undefined && c.bytecode === undefined) return { network: net, address, kind: 'externally-owned-account', isContract: false, codeSize: 0, codeHash: null, standards: [], implementation: null, native: c };
    const bc = str(c.bytecode);
    const standards: string[] = [];
    const [dec, sup] = await Promise.all([this.constant(address, 'decimals()', ''), this.constant(address, 'totalSupply()', '')]);
    if (dec && sup) standards.push('trc20');
    return { network: net, address, kind: 'contract', isContract: true, codeSize: bc ? bc.length / 2 : null, codeHash: str(c.code_hash), standards, implementation: null, native: { ...c, bytecode: bc ? `${bc.length / 2} bytes` : undefined, abi: c.abi ? '[present]' : undefined } };
  }
  private decodeLogs(info: any, tx: { hash: string; block: string | null; ts: ReturnType<typeof tsFromMillis> }): Transfer[] {
    const out: Transfer[] = [];
    asArr(info.log).forEach((l, i) => {
      const topics = asArr(l.topics).map(String);
      if (topics.length === 3 && topics[0]!.toLowerCase().replace(/^0x/, '') === TRANSFER_TOPIC && /^[0-9a-f]{64}$/i.test(String(l.data ?? ''))) {
        out.push({
          network: this.descriptor.networkId, txHash: tx.hash, index: String(i), kind: 'transfer', from: fromLogAddr(topics[1]!), to: fromLogAddr(topics[2]!), asset: tokenRef(fromLogAddr(String(l.address)), 'trc20', null, null),
          amount: amountFromRaw(BigInt('0x' + l.data), null), block: { number: tx.block, hash: null }, timestamp: tx.ts, native: l,
        });
      }
    });
    return out;
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    const net = this.descriptor.networkId;
    const warnings = ['TRC-20 amounts are raw (decimals are not resolved per log); native values are in sun'];
    if (q.txHash) {
      const { tx, info } = await this.tx(q.txHash);
      const c = asObj(asArr(asObj(tx.raw_data).contract)[0]);
      const v = asObj(asObj(c.parameter).value);
      const block = { number: str(info.blockNumber), hash: null };
      const ts = info.blockTimeStamp !== undefined ? tsFromMillis(str(info.blockTimeStamp)!) : null;
      const items: Transfer[] = [];
      const ok = str(asObj(asArr(tx.ret)[0]).contractRet) === 'SUCCESS';
      if (ok && c.type === 'TransferContract') items.push({ network: net, txHash: q.txHash, index: 'tx', kind: 'transfer', from: str(v.owner_address), to: str(v.to_address), asset: nativeRef(this.descriptor), amount: amountFromRaw(BigInt(str(v.amount)!), SUN), block, timestamp: ts, native: c });
      if (ok && c.type === 'TransferAssetContract') items.push({ network: net, txHash: q.txHash, index: 'tx', kind: 'transfer', from: str(v.owner_address), to: str(v.to_address), asset: tokenRef(String(v.asset_name), 'trc10', null, null), amount: amountFromRaw(BigInt(str(v.amount)!), null), block, timestamp: ts, native: c });
      if (ok) items.push(...this.decodeLogs(info, { hash: q.txHash, block: block.number, ts }));
      return { items, nextCursor: null, warnings };
    }
    if (q.address && this.grid) {
      const limit = clampLimit(q.limit, 25, 200);
      const c = cursorDecode(q.cursor);
      const r = strictObj(await getJson(this.pool, this.descriptor, `/v1/accounts/${q.address}/transactions/trc20`, { limit, ...(c?.fp ? { fingerprint: c.fp } : {}), ...(q.asset ? { contract_address: q.asset } : {}) }, 'address transfers'));
      const items: Transfer[] = asArr(r.data).map((t) => {
        const ti = asObj(t.token_info);
        const dec = toInt(ti.decimals);
        return {
          network: net, txHash: String(t.transaction_id), index: '0', kind: 'transfer' as const, from: str(t.from), to: str(t.to), asset: tokenRef(String(ti.address), 'trc20', str(ti.symbol), dec), amount: amountFromRaw(BigInt(str(t.value) ?? '0'), dec),
          block: null, timestamp: t.block_timestamp !== undefined ? tsFromMillis(str(t.block_timestamp)!) : null, native: t,
        };
      });
      const fp = str(asObj(asObj(r.meta)).fingerprint);
      return { items, nextCursor: fp ? cursorEncode({ fp }) : null, warnings: ['TRC-20 transfers only (TronGrid v1)'] };
    }
    throw new ChainIntelError('invalid_input', this.grid ? 'provide txHash or address' : 'provide txHash (address queries need options.tronGrid)', { network: net });
  }
  async getNft(collection: string, tokenId: string): Promise<Nft> {
    const id = pad(BigInt(tokenId).toString(16));
    const owner = await this.constant(collection, 'ownerOf(uint256)', id);
    if (!owner || !/^[0-9a-f]{64}$/i.test(owner)) throw notFound(this.descriptor, 'NFT');
    const uri = abiString(await this.constant(collection, 'tokenURI(uint256)', id));
    return { network: this.descriptor.networkId, collection, tokenId, standard: 'trc721', owner: fromLogAddr(owner), uri, balance: null, native: { owner, uri } };
  }
  async getEvents(q: EventQuery): Promise<Page<ChainEvent>> {
    const net = this.descriptor.networkId;
    if (q.txHash) {
      const info = strictObj(await this.post('/wallet/gettransactioninfobyid', { value: q.txHash }, 'transaction info'));
      if (info.id === undefined) throw notFound(this.descriptor, 'transaction');
      const ts = info.blockTimeStamp !== undefined ? tsFromMillis(str(info.blockTimeStamp)!) : null;
      const items: ChainEvent[] = asArr(info.log).map((l, i) => {
        const topics = asArr(l.topics).map(String);
        const isT = topics[0]?.toLowerCase() === TRANSFER_TOPIC && topics.length === 3;
        return {
          network: net, txHash: q.txHash!, index: String(i), emitter: l.address ? fromLogAddr(String(l.address)) : null, name: isT ? 'Transfer' : null,
          fields: isT ? { from: fromLogAddr(topics[1]!), to: fromLogAddr(topics[2]!), value: BigInt('0x' + String(l.data)).toString() } : { topics, data: str(l.data) }, block: { number: str(info.blockNumber), hash: null }, timestamp: ts, native: l,
        };
      });
      return { items, nextCursor: null, warnings: [] };
    }
    if (q.emitter && this.grid) {
      const limit = clampLimit(q.limit, 25, 200);
      const c = cursorDecode(q.cursor);
      const r = strictObj(await getJson(this.pool, this.descriptor, `/v1/contracts/${q.emitter}/events`, { limit, ...(c?.fp ? { fingerprint: c.fp } : {}), ...(q.blockNumber ? { block_number: q.blockNumber } : {}) }, 'contract events'));
      const items: ChainEvent[] = asArr(r.data).map((e, i) => ({
        network: net, txHash: str(e.transaction_id), index: String(e.event_index ?? i), emitter: str(e.contract_address), name: str(e.event_name), fields: asObj(e.result), block: { number: str(e.block_number), hash: null },
        timestamp: e.block_timestamp !== undefined ? tsFromMillis(str(e.block_timestamp)!) : null, native: e,
      }));
      const fp = str(asObj(r.meta).fingerprint);
      return { items, nextCursor: fp ? cursorEncode({ fp }) : null, warnings: ['decoded by TronGrid'] };
    }
    throw new ChainIntelError('invalid_input', this.grid ? 'provide txHash or emitter' : 'provide txHash (contract-wide events need options.tronGrid)', { network: net });
  }
  async getFees(): Promise<FeeEstimate> {
    const r = strictObj(await this.post('/wallet/getchainparameters', {}, 'chain parameters'));
    const m = new Map<string, string>(asArr(r.chainParameter).map((p) => [String(asObj(p).key), String(str(asObj(p).value) ?? '0')]));
    const energy = m.get('getEnergyFee');
    const bw = m.get('getTransactionFee');
    if (energy === undefined || bw === undefined) throw new ChainIntelError('data_inconsistent', 'chain parameters lack energy/bandwidth prices', { network: this.descriptor.networkId });
    return {
      network: this.descriptor.networkId, model: 'resource-prices', asOf: null,
      tiers: [{ label: 'energy', price: amountFromRaw(BigInt(energy), SUN), unit: 'energy' }, { label: 'bandwidth', price: amountFromRaw(BigInt(bw), SUN), unit: 'byte' }],
      parameters: { ...(m.get('getCreateAccountFee') ? { createAccountFee: amountFromRaw(BigInt(m.get('getCreateAccountFee')!), SUN) } : {}) }, native: r,
    };
  }
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    const limit = clampLimit(q.limit, 25, 200);
    const c = cursorDecode(q.cursor);
    const r = strictObj(await getJson(this.pool, this.descriptor, `/v1/accounts/${address}/transactions`, { limit, ...(c?.fp ? { fingerprint: c.fp } : {}) }, 'address history'));
    const items: TransactionSummary[] = asArr(r.data).map((t) => ({
      network: this.descriptor.networkId, hash: String(t.txID), status: str(asObj(asArr(t.ret)[0]).contractRet) === 'SUCCESS' ? 'success' : 'failed', block: { number: str(t.blockNumber), hash: null },
      timestamp: t.block_timestamp !== undefined ? tsFromMillis(str(t.block_timestamp)!) : null, cursor: String(t.txID), native: t,
    }));
    const fp = str(asObj(r.meta).fingerprint);
    return { items, nextCursor: fp ? cursorEncode({ fp }) : null, warnings: ['TronGrid v1: normal transactions only'] };
  }
}

function abiString(hex: string | null): string | null {
  if (!hex) return null;
  const b = Buffer.from(hex, 'hex');
  if (b.length === 32) {
    const end = b.indexOf(0);
    return b.subarray(0, end < 0 ? 32 : end).toString('utf8') || null;
  }
  if (b.length < 64) return null;
  const off = Number(b.readBigUInt64BE(24));
  if (off + 32 > b.length) return null;
  const len = Number(b.readBigUInt64BE(off + 24));
  if (len > 4096 || off + 32 + len > b.length) return null;
  return b.subarray(off + 32, off + 32 + len).toString('utf8');
}
