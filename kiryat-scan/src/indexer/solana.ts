import { ChainIntelError } from '../model/errors.ts';
import { RpcError } from '../transport/http.ts';
import { asArr, asObj, str } from '../util/json.ts';
import type { RpcManager } from './rpc-manager.ts';
import { DEFAULT_CATALOG, type ProgramCatalog } from './programs.ts';
import { deriveTokenActivity } from './token-derive.ts';
import type { ChainSource, Derived, EndpointHealth, EventRecord, Level, Scope, SourceBlock, TokenSeenRecord, TransferRecord, TxRecord } from './types.ts';

/** Versão máxima de transação aceita nas leituras. A mainnet já produz transações v1: com 0 o nó recusa o bloco/transação inteiro (erro -32015). Verificado ao vivo em 2026-12-22. */
const MAX_TX_VERSION = 1;

const NATIVE_PROGRAM = '11111111111111111111111111111111';
const MAX_EVENT_B64 = 12_000;
const ERR_SKIPPED = -32007;
const ERR_NOT_AVAILABLE = -32004;
const ERR_LONG_TERM = -32009;

const keyOf = (k: unknown): string | null => (typeof k === 'string' ? k : str(asObj(k).pubkey));
const big = (x: unknown): string | null => {
  const s = str(x);
  return s !== null && /^\d+$/.test(s) ? s : null;
};

/**
 * Fonte Solana (JSON-RPC). Slots podem não ter bloco; o nível "confirmed" pode sofrer reorganização antes de "finalized".
 * Não há mempool: transações "processed"/pendentes não são indexadas.
 */
export class SolanaSource implements ChainSource {
  readonly network: string;
  readonly model = { heights: 'slot-with-skips', skipMargin: 32, pendingVisible: false } as const;
  private readonly rpc: RpcManager;
  private readonly catalog: ProgramCatalog;
  constructor(rpc: RpcManager, network = 'solana', catalog: ProgramCatalog = DEFAULT_CATALOG) {
    this.rpc = rpc;
    this.network = network;
    this.catalog = catalog;
  }
  endpoints(): EndpointHealth[] {
    return this.rpc.health();
  }
  async heads(): Promise<{ latest: string; finalized: string }> {
    const [c, f] = await Promise.all([this.rpc.call('getSlot', [{ commitment: 'confirmed' }]), this.rpc.call('getSlot', [{ commitment: 'finalized' }])]);
    const latest = big(c.result), finalized = big(f.result);
    if (latest === null || finalized === null) throw new ChainIntelError('data_inconsistent', 'getSlot returned a non-integer', { network: this.network });
    // um nó levemente atrasado pode devolver finalized > confirmed: a cabeça confirmada nunca fica abaixo da finalizada
    return { latest: BigInt(latest) < BigInt(finalized) ? finalized : latest, finalized };
  }
  async listHeights(from: string, to: string, level: Level): Promise<string[]> {
    if (BigInt(to) < BigInt(from)) return [];
    if (BigInt(to) - BigInt(from) > 500_000n) throw new ChainIntelError('invalid_input', 'range too large for getBlocks (max 500000)', { network: this.network });
    const { result } = await this.rpc.call('getBlocks', [Number(from), Number(to), { commitment: level }], { appFailover: [ERR_NOT_AVAILABLE] });
    const out = asArr(result).map((x) => big(x));
    if (out.some((x) => x === null)) throw new ChainIntelError('data_inconsistent', 'getBlocks returned a non-integer slot', { network: this.network });
    return out as string[];
  }
  async fetchBlock(height: string, level: Level, o: { crossCheck?: boolean } = {}): Promise<SourceBlock | null> {
    const params = [Number(height), { encoding: 'jsonParsed', transactionDetails: 'full', rewards: false, maxSupportedTransactionVersion: MAX_TX_VERSION, commitment: level }];
    let raw: unknown;
    let endpointId: string;
    try {
      if (o.crossCheck) {
        const q = await this.rpc.quorum<any>('getBlock', params, 2, (r) => `${str(r?.blockhash)}:${asArr(r?.transactions).length}`);
        if (q.answers.length < 2) throw new ChainIntelError('upstream_unavailable', 'cross-check requires two reachable endpoints', { retriable: true, network: this.network });
        if (!q.agreed) throw new ChainIntelError('data_inconsistent', `endpoints disagree on slot ${height}: ${q.answers.map((a) => `${a.endpointId}=${a.key}`).join(' vs ')}`, { network: this.network });
        raw = q.result;
        endpointId = q.answers.map((a) => a.endpointId).join('+');
      } else {
        const r = await this.rpc.call('getBlock', params, { appFailover: [ERR_NOT_AVAILABLE, ERR_LONG_TERM] });
        raw = r.result;
        endpointId = r.endpointId;
      }
    } catch (e) {
      if (e instanceof RpcError) {
        if (e.rpcCode === ERR_SKIPPED) return null;
        if (e.rpcCode === ERR_NOT_AVAILABLE) throw new ChainIntelError('upstream_unavailable', `slot ${height} is not available yet on any endpoint`, { retriable: true, network: this.network });
        if (e.rpcCode === ERR_LONG_TERM) throw new ChainIntelError('upstream_unavailable', `slot ${height} is outside the retention of the endpoints (configure an archive endpoint)`, { retriable: true, network: this.network });
      }
      throw e;
    }
    if (raw === null || raw === undefined) return null;
    const b = asObj(raw);
    const hash = str(b.blockhash);
    if (!hash) throw new ChainIntelError('data_inconsistent', `slot ${height}: block without blockhash`, { network: this.network });
    const parent = big(b.parentSlot);
    const t = b.blockTime === null || b.blockTime === undefined ? null : Number(str(b.blockTime));
    return { height, hash, parentHeight: parent, parentHash: str(b.previousBlockhash), time: t !== null && Number.isFinite(t) ? t : null, txCount: asArr(b.transactions).length, payload: raw, source: endpointId };
  }

  derive(block: SourceBlock, scope: Scope): Derived {
    const d: Derived = { txs: [], transfers: [], tokens: [], events: [], accountLinks: [] };
    const watchA = new Set(scope.accounts), watchP = new Set(scope.programs), watchM = new Set(scope.mints);
    const tokSeen = new Set<string>();
    const txs = asArr(asObj(block.payload).transactions);
    txs.forEach((t, position) => {
      // getTransaction informa a posição real no bloco; num bloco completo ela é a própria posição na lista
      const ti = str(t.transactionIndex);
      const index = ti !== null && /^\d+$/.test(ti) ? Number(ti) : position;
      const tx = asObj(t.transaction), meta = asObj(t.meta), msg = asObj(tx.message);
      const sig = str(asArr(tx.signatures)[0]);
      if (!sig) throw new ChainIntelError('data_inconsistent', `slot ${block.height} tx #${index}: no signature`, { network: this.network });
      const rawKeys = asArr(msg.accountKeys);
      const keys: string[] = rawKeys.map((k) => keyOf(k) ?? '');
      if (keys.some((k) => !k)) throw new ChainIntelError('data_inconsistent', `slot ${block.height} tx ${sig}: malformed accountKeys`, { network: this.network });
      const loaded = asObj(meta.loadedAddresses);
      const all = [...new Set([...keys, ...asArr(loaded.writable).map((x) => str(x) ?? ''), ...asArr(loaded.readonly).map((x) => str(x) ?? '')].filter(Boolean))];
      const nSign = Number(str(asObj(msg.header).numRequiredSignatures) ?? 0);
      const signers = rawKeys.some((k) => typeof k === 'object') ? rawKeys.filter((k) => asObj(k).signer === true).map((k) => keyOf(k)!) : keys.slice(0, nSign);
      const success = meta.err === null || meta.err === undefined;
      // mapa conta-de-token → { mint, owner, decimals, program }
      const tmap = new Map<string, { mint: string; owner: string | null; decimals: number | null; program: string | null }>();
      for (const b of [...asArr(meta.preTokenBalances), ...asArr(meta.postTokenBalances)]) {
        const idx = Number(str(b.accountIndex));
        const acct = all[idx] ?? keys[idx];
        const mint = str(b.mint);
        if (!acct || !mint) continue;
        const dec = str(asObj(b.uiTokenAmount).decimals);
        tmap.set(acct, { mint, owner: str(b.owner), decimals: dec === null ? null : Number(dec), program: str(b.programId) });
      }
      // instruções (topo + internas) em ordem determinística
      type Ix = { ix: any; i: number; inner: number | null };
      const ixs: Ix[] = [];
      asArr(msg.instructions).forEach((ix, i) => ixs.push({ ix, i, inner: null }));
      for (const g of asArr(meta.innerInstructions)) {
        const gi = Number(str(g.index));
        asArr(g.instructions).forEach((ix, j) => ixs.push({ ix, i: gi, inner: j }));
      }
      const programs = [...new Set(ixs.map((x) => str(asObj(x.ix).programId) ?? '').filter(Boolean))];
      if (scope.mode === 'watchlist') {
        const touches = all.some((a) => watchA.has(a)) || programs.some((p) => watchP.has(p)) || [...tmap.values()].some((m) => watchM.has(m.mint));
        if (!touches) return;
      }
      d.txs.push({ network: this.network, signature: sig, height: block.height, index, success, err: success ? null : JSON.stringify(meta.err).slice(0, 500), fee: str(meta.fee) ?? '0', signers, programs, time: block.time });
      for (const mint of new Set([...tmap.values()].map((m) => m.mint))) (d.mintLinks ??= []).push({ mint, signature: sig, txIndex: index });
      const links = new Set<string>(signers);
      for (const a of all) if (watchA.has(a)) links.add(a);
      for (const m of tmap.values()) {
        const k = `${m.mint}`;
        if (!tokSeen.has(k)) { tokSeen.add(k); d.tokens.push({ network: this.network, mint: m.mint, decimals: m.decimals, program: m.program, height: block.height }); }
      }
      if (success) {
        for (const { ix: raw, i, inner } of ixs) {
          const ix = asObj(raw), parsed = asObj(ix.parsed), info = asObj(parsed.info);
          const type = str(parsed.type), program = str(ix.program), programId = str(ix.programId) ?? '';
          if (!type || !program) continue;
          const mk = (kind: TransferRecord['kind'], from: string | null, to: string | null, mint: string | null, amount: string | null, decimals: number | null): void => {
            if (amount === null) throw new ChainIntelError('data_inconsistent', `slot ${block.height} tx ${sig}: ${program}.${type} without amount`, { network: this.network });
            const fm = from ? tmap.get(from) : undefined, tm = to ? tmap.get(to) : undefined;
            const fMint = mint ?? fm?.mint ?? tm?.mint ?? null;
            const rec: TransferRecord = {
              id: `${sig}:${i}:${inner ?? '-'}`, network: this.network, height: block.height, signature: sig, ix: i, inner, kind, from, to,
              fromOwner: kind === 'native' ? from : (fm?.owner ?? null), toOwner: kind === 'native' ? to : (tm?.owner ?? null), mint: fMint, amount,
              decimals: decimals ?? fm?.decimals ?? tm?.decimals ?? null, program: programId || program, time: block.time,
            };
            if (scope.mode === 'watchlist' && !(watchA.has(from ?? '') || watchA.has(to ?? '') || watchA.has(rec.fromOwner ?? '') || watchA.has(rec.toOwner ?? '') || watchP.has(programId) || (rec.mint !== null && watchM.has(rec.mint)))) return;
            d.transfers.push(rec);
            for (const a of [rec.fromOwner, rec.toOwner]) if (a) links.add(a);
          };
          if (program === 'system' && (type === 'transfer' || type === 'transferWithSeed')) mk('native', str(info.source), str(info.destination), null, big(info.lamports), 9);
          else if (program === 'spl-token' || program === 'spl-token-2022') {
            const ta = asObj(info.tokenAmount);
            if (type === 'transfer' || type === 'transferChecked') mk('spl-transfer', str(info.source), str(info.destination), str(info.mint), big(ta.amount) ?? big(info.amount), ta.decimals === undefined ? null : Number(str(ta.decimals)));
            else if (type === 'mintTo' || type === 'mintToChecked') mk('spl-mint', null, str(info.account), str(info.mint), big(ta.amount) ?? big(info.amount), ta.decimals === undefined ? null : Number(str(ta.decimals)));
            else if (type === 'burn' || type === 'burnChecked') mk('spl-burn', str(info.account), null, str(info.mint), big(ta.amount) ?? big(info.amount), ta.decimals === undefined ? null : Number(str(ta.decimals)));
          }
        }
        deriveTokenActivity(d, { network: this.network, height: block.height, time: block.time, signature: sig, txIndex: index, signers, programs, accounts: all, meta, instructions: ixs }, this.catalog);
        // eventos: "Program data:" (Anchor) atribuídos ao programa no topo da pilha de invocações
        const stack: string[] = [];
        asArr(meta.logMessages).forEach((l, li) => {
          const line = str(l) ?? '';
          let m: RegExpExecArray | null;
          if ((m = /^Program (\S+) invoke \[\d+\]/.exec(line))) stack.push(m[1]!);
          else if (/^Program \S+ (success|failed)/.test(line)) stack.pop();
          else if (line.startsWith('Program data: ')) {
            const prog = stack.at(-1) ?? NATIVE_PROGRAM;
            if (scope.mode === 'watchlist' && watchP.size > 0 && !watchP.has(prog)) return;
            line.slice('Program data: '.length).split(' ').filter(Boolean).forEach((b64, k) => {
              const truncated = b64.length > MAX_EVENT_B64;
              d.events.push({ id: `${sig}:${li}:${k}`, network: this.network, height: block.height, signature: sig, program: prog, logIndex: li, kind: 'anchor-data', data: truncated ? b64.slice(0, MAX_EVENT_B64) : b64, discriminator: Buffer.from(b64.slice(0, 16), 'base64').subarray(0, 8).toString('hex') || null, truncated, time: block.time });
            });
          } else if (scope.textLogs && line.startsWith('Program log: ')) {
            const prog = stack.at(-1) ?? NATIVE_PROGRAM;
            if (scope.mode === 'watchlist' && watchP.size > 0 && !watchP.has(prog)) return;
            d.events.push({ id: `${sig}:${li}:0`, network: this.network, height: block.height, signature: sig, program: prog, logIndex: li, kind: 'log', data: line.slice(13, 1013), discriminator: null, truncated: line.length > 1013, time: block.time });
          }
        });
      }
      for (const a of links) d.accountLinks.push({ account: a, signature: sig });
    });
    return d;
  }
}
export type { TxRecord, TokenSeenRecord, EventRecord };
