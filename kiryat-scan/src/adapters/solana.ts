import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, AssetRef, Balance, Block, BlockRef, Contract, FeeEstimate, Finality, NetworkDescriptor, Page, PageQuery, Token, Transaction, TransactionSummary, Transfer, TransferQuery, Wallet,
} from '../model/types.ts';
import { amountFromRaw } from '../model/amount.ts';
import { JsonRpcClient, RpcError } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, toInt, strictObj } from '../util/json.ts';
import { tsFromSeconds } from '../util/time.ts';
import { cursorDecode, cursorEncode, nativeRef, notFound, tokenRef } from './shared.ts';
import { metaplexMetadataAddress, parseMetaplexMetadata } from '../util/solana-pda.ts';

/** Versão máxima de transação aceita nas leituras. A mainnet já produz transações v1: com 0 o nó recusa o bloco/transação inteiro (erro -32015). Verificado ao vivo em 2026-12-22. */
const MAX_TX_VERSION = 1;

const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const LAMPORT = 9;

export class SolanaAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  /** 'live': validado contra nós REAIS da mainnet em 2026-12-22 (scripts/smoke-live.ts; evidência em docs/VERIFICACAO_AO_VIVO.md). */
  readonly verification = 'live' as const;
  private readonly rpc: JsonRpcClient;
  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.rpc = new JsonRpcClient(ctx.pool);
    const hist = S;
    this.capabilities = matrix({
      block: P('blocks are addressed by slot; blocks cannot be fetched by blockhash and skipped slots have no block'),
      transaction: S, wallet: S, balance: S,
      tokenBalances: P('SPL Token and Token-2022 accounts of the owner, summed per mint; no symbols/names (token metadata is a separate program)', 'a DAS/metadata indexer for names and symbols'),
      token: P('mint supply, decimals and authorities; name/symbol only when the Token-2022 metadata extension is present', 'Metaplex/DAS indexer for names and symbols'),
      contract: P('program account only: executable flag, loader and program-data address; no IDL or source'),
      transfers: P('decoded from system and SPL Token/Token-2022 parsed instructions (top-level and inner); by-address queries fetch one transaction per signature and are capped', 'an indexer for full address history of transfers'),
      nft: U('NFTs are SPL tokens plus Metaplex metadata accounts; reading them needs a DAS-compatible RPC', 'a DAS-compatible RPC (getAssetsByOwner)'),
      events: U('Solana has no protocol-level event log; programs emit unstructured log messages decodable only with the program IDL', 'program IDL'),
      fees: P('recent prioritization fees (micro-lamports per compute unit); the base fee per signature is a protocol constant'),
      history: hist, monitoring: monitoringFrom(S, hist),
    });
  }
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const actual = str(await this.rpc.call('getGenesisHash'));
    return { ok: expected === null || expected === actual, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    return String(await this.rpc.call('getSlot', [{ commitment: 'confirmed' }]));
  }
  private async finalizedSlot(): Promise<bigint> {
    return BigInt(String(await this.rpc.call('getSlot', [{ commitment: 'finalized' }])));
  }
  private async slotOf(ref: BlockRef): Promise<bigint> {
    if (ref === 'latest') return BigInt(await this.getLatestBlockNumber());
    if (ref === 'finalized') return this.finalizedSlot();
    if ('number' in ref) return BigInt(ref.number);
    throw new ChainIntelError('invalid_input', 'Solana blocks are addressed by slot number, not by blockhash', { network: this.descriptor.networkId });
  }
  async getBlock(ref: BlockRef): Promise<Block> {
    const slot = await this.slotOf(ref);
    let o: any;
    try {
      o = await this.rpc.call('getBlock', [Number(slot), { encoding: 'json', transactionDetails: 'signatures', rewards: false, maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: 'confirmed' }]);
    } catch (e) {
      if (e instanceof RpcError && (e.rpcCode === -32007 || e.rpcCode === -32009 || e.rpcCode === -32004)) throw notFound(this.descriptor, `block at slot ${slot} (skipped or unavailable)`);
      throw e;
    }
    if (!o) throw notFound(this.descriptor, 'block');
    const b = asObj(o);
    const sigs = asArr(b.signatures).map(String);
    const fin = await this.finalizedSlot().catch(() => null);
    return {
      network: this.descriptor.networkId, number: slot.toString(), hash: str(b.blockhash), parentHash: str(b.previousBlockhash), timestamp: b.blockTime !== null && b.blockTime !== undefined ? tsFromSeconds(str(b.blockTime)!) : null,
      transactionCount: sigs.length, transactionHashes: sigs, finality: fin === null ? 'unknown' : slot <= fin ? 'finalized' : 'confirmed', native: o,
    };
  }
  private finalityOf(s: string | null): Finality {
    return s === 'finalized' ? 'finalized' : s === 'confirmed' ? 'confirmed' : s === 'processed' ? 'unconfirmed' : 'unknown';
  }
  private async fetchTx(sig: string): Promise<{ tx: any; status: any }> {
    const [tx, st] = await Promise.all([
      this.rpc.call('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: 'confirmed' }]),
      this.rpc.call('getSignatureStatuses', [[sig], { searchTransactionHistory: true }]),
    ]);
    if (!tx) throw notFound(this.descriptor, 'transaction');
    return { tx: asObj(tx), status: asObj(asArr(asObj(st).value)[0]) };
  }
  async getTransaction(hash: string): Promise<Transaction> {
    const { tx, status } = await this.fetchTx(hash);
    const meta = asObj(tx.meta);
    const keys = asArr(asObj(asObj(tx.transaction).message).accountKeys).map((k) => (typeof k === 'string' ? k : String(asObj(k).pubkey)));
    const failed = meta.err !== null && meta.err !== undefined;
    return {
      network: this.descriptor.networkId, hash, status: failed ? 'failed' : 'success', nativeStatus: failed ? JSON.stringify(meta.err).slice(0, 200) : 'Ok', finality: this.finalityOf(str(status.confirmationStatus)),
      block: { number: str(tx.slot), hash: null }, index: null, timestamp: tx.blockTime !== null && tx.blockTime !== undefined ? tsFromSeconds(str(tx.blockTime)!) : null, from: keys[0] ?? null, to: null, value: null,
      fee: meta.fee !== undefined ? amountFromRaw(BigInt(str(meta.fee)!), LAMPORT) : null, kind: asObj(tx.transaction).message?.versioned === true ? 'v0' : 'transaction', native: tx,
    };
  }
  async getWallet(address: string): Promise<Wallet> {
    const r = strictObj(await this.rpc.call('getAccountInfo', [address, { encoding: 'jsonParsed', commitment: 'confirmed' }]));
    if (r.value === null || r.value === undefined) return { network: this.descriptor.networkId, address, exists: false, isContract: false, nativeBalance: amountFromRaw(0n, LAMPORT), sequence: null, native: r };
    const v = asObj(r.value);
    return { network: this.descriptor.networkId, address, exists: true, isContract: v.executable === true, nativeBalance: amountFromRaw(BigInt(str(v.lamports)!), LAMPORT), sequence: null, native: r };
  }
  private async tokenAccounts(owner: string, filter: { mint: string } | { programId: string }): Promise<any[]> {
    const r = strictObj(await this.rpc.call('getTokenAccountsByOwner', [owner, filter, { encoding: 'jsonParsed', commitment: 'confirmed' }]));
    return asArr(r.value);
  }
  async getBalance(address: string, asset: AssetQuery = {}): Promise<Balance> {
    const net = this.descriptor.networkId;
    if (!asset.token) {
      const r = strictObj(await this.rpc.call('getBalance', [address, { commitment: 'confirmed' }]));
      return { network: net, address, asset: nativeRef(this.descriptor), amount: amountFromRaw(BigInt(str(r.value) ?? '0'), LAMPORT), atBlock: str(asObj(r.context).slot), native: r };
    }
    const accounts = await this.tokenAccounts(address, { mint: asset.token });
    let total = 0n;
    let decimals: number | null = null;
    for (const a of accounts) {
      const ta = asObj(asObj(asObj(asObj(asObj(a).account).data).parsed).info).tokenAmount;
      total += BigInt(str(asObj(ta).amount) ?? '0');
      decimals = toInt(asObj(ta).decimals) ?? decimals;
    }
    if (decimals === null) {
      const m = await this.getToken(asset.token).catch(() => null);
      decimals = m?.decimals ?? null;
    }
    return { network: net, address, asset: tokenRef(asset.token, 'spl-token', null, decimals), amount: amountFromRaw(total, decimals), atBlock: null, native: accounts };
  }
  async getTokenBalances(address: string, o: PageQuery & { tokens?: string[] }): Promise<Page<Balance>> {
    const per = new Map<string, { total: bigint; decimals: number | null; program: string; accounts: any[] }>();
    for (const [programId, std] of [[TOKEN_PROGRAM, 'spl-token'], [TOKEN_2022_PROGRAM, 'spl-token-2022']] as const) {
      for (const a of await this.tokenAccounts(address, { programId })) {
        const info = asObj(asObj(asObj(asObj(a).account).data).parsed).info;
        const mint = str(asObj(info).mint);
        if (!mint) continue;
        if (o.tokens && !o.tokens.includes(mint)) continue;
        const ta = asObj(asObj(info).tokenAmount);
        const e = per.get(mint) ?? { total: 0n, decimals: toInt(ta.decimals), program: std, accounts: [] };
        e.total += BigInt(str(ta.amount) ?? '0');
        e.accounts.push(a);
        per.set(mint, e);
      }
    }
    const all = [...per.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1));
    const start = cursorDecode(o.cursor)?.after as string | undefined;
    const limit = clampLimit(o.limit, 50, 200);
    const rest = start ? all.filter(([m]) => m > start) : all;
    const page = rest.slice(0, limit);
    const items: Balance[] = page.map(([mint, e]) => ({
      network: this.descriptor.networkId, address, asset: tokenRef(mint, e.program, null, e.decimals), amount: amountFromRaw(e.total, e.decimals), atBlock: null, native: e.accounts,
    }));
    return { items, nextCursor: rest.length > limit ? cursorEncode({ after: page[page.length - 1]![0] }) : null, warnings: ['balances are summed across all token accounts of the owner per mint; symbols/names are not resolved'] };
  }
  async getToken(id: string): Promise<Token> {
    const r = strictObj(await this.rpc.call('getAccountInfo', [id, { encoding: 'jsonParsed', commitment: 'confirmed' }]));
    if (!r.value) throw notFound(this.descriptor, 'mint');
    const v = asObj(r.value);
    const parsed = asObj(asObj(v.data).parsed);
    if (parsed.type !== 'mint') throw new ChainIntelError('invalid_input', `${id} is not an SPL token mint`, { network: this.descriptor.networkId });
    const info = asObj(parsed.info);
    const dec = toInt(info.decimals);
    let symbol: string | null = null;
    let name: string | null = null;
    for (const ext of asArr(info.extensions)) {
      if (asObj(ext).extension === 'tokenMetadata') {
        const st = asObj(asObj(ext).state);
        symbol = str(st.symbol);
        name = str(st.name);
      }
    }
    // Sem a extensão tokenMetadata (SPL clássico e parte dos Token-2022), nome e símbolo ficam na conta Metaplex do mint.
    // É uma leitura extra e opcional: se a conta não existir ou a leitura falhar, os campos continuam nulos (nada é inventado).
    let metadata: unknown = null;
    if (symbol === null && name === null) {
      const pda = metaplexMetadataAddress(id);
      if (pda) {
        try {
          const m = strictObj(await this.rpc.call('getAccountInfo', [pda, { encoding: 'base64', commitment: 'confirmed' }]));
          const raw = asArr(asObj(m.value).data)[0];
          const md = typeof raw === 'string' ? parseMetaplexMetadata(Buffer.from(raw, 'base64'), id) : null;
          if (md) { symbol = md.symbol; name = md.name; metadata = { source: 'metaplex-token-metadata', account: pda, uri: md.uri }; }
        } catch { /* metadados são opcionais */ }
      }
    }
    return {
      network: this.descriptor.networkId, id, standard: str(v.owner) === TOKEN_2022_PROGRAM ? 'spl-token-2022' : 'spl-token', symbol, name, decimals: dec,
      totalSupply: info.supply !== undefined ? amountFromRaw(BigInt(str(info.supply)!), dec) : null, native: metadata ? { ...r, metadata } : r,
    };
  }
  async getContract(address: string): Promise<Contract> {
    const r = strictObj(await this.rpc.call('getAccountInfo', [address, { encoding: 'jsonParsed', commitment: 'confirmed' }]));
    const net = this.descriptor.networkId;
    if (!r.value) return { network: net, address, kind: 'account-not-found', isContract: false, codeSize: null, codeHash: null, standards: [], implementation: null, native: r };
    const v = asObj(r.value);
    const exec = v.executable === true;
    const parsed = asObj(asObj(v.data).parsed);
    const programData = str(asObj(parsed.info).programData);
    return {
      network: net, address, kind: exec ? 'program' : 'account', isContract: exec, codeSize: toInt(v.space), codeHash: null, standards: exec && asObj(v.data).program ? [String(asObj(v.data).program)] : [],
      implementation: programData, native: r,
    };
  }
  /** Extrai transferências de um tx já decodificado (jsonParsed). */
  private transfersOf(tx: any): Transfer[] {
    const meta = asObj(tx.meta);
    const keys = asArr(asObj(asObj(tx.transaction).message).accountKeys).map((k) => (typeof k === 'string' ? k : String(asObj(k).pubkey)));
    const tokAcc = new Map<string, { owner: string | null; mint: string; decimals: number | null }>();
    for (const tb of [...asArr(meta.preTokenBalances), ...asArr(meta.postTokenBalances)]) {
      const i = toInt(asObj(tb).accountIndex);
      if (i !== null && keys[i]) tokAcc.set(keys[i]!, { owner: str(asObj(tb).owner), mint: String(asObj(tb).mint), decimals: toInt(asObj(asObj(tb).uiTokenAmount).decimals) });
    }
    const sig = String(asArr(asObj(tx.transaction).signatures)[0] ?? '');
    const block = { number: str(tx.slot), hash: null };
    const timestamp = tx.blockTime !== null && tx.blockTime !== undefined ? tsFromSeconds(str(tx.blockTime)!) : null;
    const out: Transfer[] = [];
    const ixs: { ix: any; idx: string }[] = [];
    asArr(asObj(asObj(tx.transaction).message).instructions).forEach((ix, i) => ixs.push({ ix, idx: String(i) }));
    asArr(meta.innerInstructions).forEach((g) => asArr(asObj(g).instructions).forEach((ix, j) => ixs.push({ ix, idx: `${toInt(asObj(g).index)}.${j}` })));
    if (meta.err !== null && meta.err !== undefined) return [];
    for (const { ix, idx } of ixs) {
      const p = asObj(ix.parsed);
      const info = asObj(p.info);
      const prog = str(ix.program);
      const base = { network: this.descriptor.networkId, txHash: sig, index: idx, kind: 'transfer' as const, block, timestamp, native: ix };
      if (prog === 'system' && (p.type === 'transfer' || p.type === 'transferWithSeed')) {
        out.push({ ...base, from: str(info.source), to: str(info.destination), asset: nativeRef(this.descriptor), amount: amountFromRaw(BigInt(str(info.lamports)!), LAMPORT) });
      } else if ((prog === 'spl-token' || prog === 'spl-token-2022') && (p.type === 'transfer' || p.type === 'transferChecked')) {
        const src = tokAcc.get(String(info.source));
        const dst = tokAcc.get(String(info.destination));
        const mint = str(info.mint) ?? src?.mint ?? dst?.mint ?? null;
        const amt = p.type === 'transferChecked' ? asObj(info.tokenAmount) : { amount: info.amount, decimals: src?.decimals ?? dst?.decimals ?? null };
        if (!mint) continue;
        const dec = toInt(amt.decimals);
        out.push({ ...base, from: src?.owner ?? str(info.authority) ?? str(info.source), to: dst?.owner ?? str(info.destination), asset: tokenRef(mint, prog, null, dec), amount: amountFromRaw(BigInt(str(amt.amount)!), dec) });
      }
    }
    return out;
  }
  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    const net = this.descriptor.networkId;
    const warnings = ['decoded from parsed system/SPL instructions; token source/destination are resolved to owners through token-balance metadata when present'];
    if (q.txHash) {
      const { tx } = await this.fetchTx(q.txHash);
      return { items: this.transfersOf(tx), nextCursor: null, warnings };
    }
    if (q.address || q.asset) {
      // Sem endereço, lista pelas assinaturas que citam o MINT (transferChecked e criação de contas carregam o mint nas chaves).
      const subject = q.address ?? q.asset!;
      const limit = clampLimit(q.limit, 10, 20);
      const c = cursorDecode(q.cursor);
      const sigs = asArr(await this.rpc.call('getSignaturesForAddress', [subject, { limit, ...(c?.before ? { before: c.before } : {}), commitment: 'confirmed' }]));
      const items: Transfer[] = [];
      for (const s of sigs) {
        if (asObj(s).err) continue;
        const tx = await this.rpc.call('getTransaction', [String(asObj(s).signature), { encoding: 'jsonParsed', maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: 'confirmed' }]);
        if (tx) items.push(...this.transfersOf(asObj(tx)).filter((t) => (!q.address || t.from === q.address || t.to === q.address) && (!q.asset || t.asset.id === q.asset)));
      }
      const last = sigs[sigs.length - 1];
      return { items, nextCursor: sigs.length === limit && last ? cursorEncode({ before: String(asObj(last).signature) }) : null, warnings: [...warnings, `inspected the latest ${sigs.length} signatures (one request each); failed transactions are skipped`] };
    }
    throw new ChainIntelError('invalid_input', 'provide txHash, address or asset', { network: net });
  }
  async getFees(): Promise<FeeEstimate> {
    const r = asArr(await this.rpc.call('getRecentPrioritizationFees', []));
    const vals = r.map((x) => BigInt(str(asObj(x).prioritizationFee) ?? '0')).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (vals.length === 0) throw new ChainIntelError('upstream_error', 'node returned no recent prioritization fees', { network: this.descriptor.networkId });
    const pct = (p: number) => vals[Math.min(vals.length - 1, Math.floor((p / 100) * vals.length))]!;
    const slots = r.map((x) => BigInt(str(asObj(x).slot) ?? '0'));
    return {
      network: this.descriptor.networkId, model: 'priority-fee-percentiles', asOf: slots.length ? slots.reduce((a, b) => (a > b ? a : b)).toString() : null,
      tiers: [{ label: 'slow', price: amountFromRaw(pct(50), null), unit: 'micro-lamport/compute-unit' }, { label: 'standard', price: amountFromRaw(pct(75), null), unit: 'micro-lamport/compute-unit' }, { label: 'fast', price: amountFromRaw(pct(95), null), unit: 'micro-lamport/compute-unit' }],
      parameters: { baseFeePerSignature: '5000 lamports (protocol default; not read from the node)', sampleSize: String(vals.length) }, native: r,
    };
  }
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    const limit = clampLimit(q.limit, 25, 100);
    const c = cursorDecode(q.cursor);
    const r = asArr(await this.rpc.call('getSignaturesForAddress', [address, { limit, ...(c?.before ? { before: c.before } : {}), commitment: 'confirmed' }]));
    const items: TransactionSummary[] = r.map((x) => {
      const o = asObj(x);
      return {
        network: this.descriptor.networkId, hash: String(o.signature), status: o.err === null || o.err === undefined ? 'success' : 'failed', block: { number: str(o.slot), hash: null },
        timestamp: o.blockTime !== null && o.blockTime !== undefined ? tsFromSeconds(str(o.blockTime)!) : null, cursor: String(o.signature), native: x,
      };
    });
    return { items, nextCursor: items.length === limit ? cursorEncode({ before: items[items.length - 1]!.hash }) : null, warnings: [] };
  }
}
