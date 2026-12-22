import { ChainIntelError } from '../model/errors.ts';
import { asArr, asObj, str } from '../util/json.ts';
import { DEFAULT_CATALOG, type ProgramCatalog } from './programs.ts';
import type { BalanceRecord, Derived, LiquidityRecord, MintEventRecord, PoolLeg, SwapRecord } from './types.ts';

export interface TxContext {
  network: string;
  height: string;
  time: number | null;
  signature: string;
  txIndex: number;
  signers: string[];
  /** Todos os programas chamados (topo + internos). */
  programs: string[];
  /** Contas da transação na ordem dos índices usados em pre/postTokenBalances. */
  accounts: string[];
  meta: Record<string, any>;
  instructions: { ix: any; i: number; inner: number | null }[];
}
const digits = (x: unknown): string | null => { const s = str(x); return s !== null && /^\d+$/.test(s) ? s : null; };
type Side = Map<string, { mint: string; owner: string | null; program: string | null; decimals: number | null; amount: string }>;

/**
 * Deriva, de UMA transação bem-sucedida, o que o motor de blocos não derivava: saldos por conta de token, criação/autoridade de mint,
 * trocas e movimentos de liquidez. Pura e determinística; dado malformado lança (nunca vira registro "vazio").
 */
export function deriveTokenActivity(d: Derived, c: TxContext, catalog: ProgramCatalog = DEFAULT_CATALOG): void {
  const balances = (d.balances ??= []), mintEvents = (d.mintEvents ??= []), swaps = (d.swaps ??= []), liquidity = (d.liquidity ??= []);
  const side = (list: unknown): Side => {
    const m: Side = new Map();
    for (const b of asArr(list)) {
      const acct = c.accounts[Number(str(b.accountIndex))], mint = str(b.mint);
      if (!acct || !mint) continue;
      const ta = asObj(b.uiTokenAmount), amount = digits(ta.amount), dec = str(ta.decimals);
      if (amount === null) throw new ChainIntelError('data_inconsistent', `slot ${c.height} tx ${c.signature}: token balance without amount`, { network: c.network });
      m.set(acct, { mint, owner: str(b.owner), program: str(b.programId), decimals: dec === null ? null : Number(dec), amount });
    }
    return m;
  };
  const pre = side(c.meta.preTokenBalances), post = side(c.meta.postTokenBalances);
  const changed: BalanceRecord[] = [];
  for (const account of new Set([...pre.keys(), ...post.keys()])) {
    const a = pre.get(account), b = post.get(account), ref = (b ?? a)!;
    const rec: BalanceRecord = {
      network: c.network, height: c.height, signature: c.signature, txIndex: c.txIndex, account, mint: ref.mint, owner: ref.owner, program: ref.program, decimals: ref.decimals,
      pre: a?.amount ?? '0', post: b?.amount ?? '0', opened: !a, closed: !b, time: c.time,
    };
    if (rec.pre !== rec.post || rec.opened || rec.closed) { balances.push(rec); changed.push(rec); }
  }

  // criação de mint e troca de autoridade
  for (const { ix: raw, i, inner } of c.instructions) {
    const ix = asObj(raw), parsed = asObj(ix.parsed), info = asObj(parsed.info), type = str(parsed.type), program = str(ix.program);
    if (!type || (program !== 'spl-token' && program !== 'spl-token-2022')) continue;
    const base = { id: `${c.signature}:${i}:${inner ?? '-'}`, network: c.network, height: c.height, signature: c.signature, txIndex: c.txIndex, ix: i, inner, program: str(ix.programId) ?? program, by: c.signers[0] ?? null, time: c.time };
    if (type === 'initializeMint' || type === 'initializeMint2') {
      const mint = str(info.mint), dec = str(info.decimals);
      if (!mint) throw new ChainIntelError('data_inconsistent', `slot ${c.height} tx ${c.signature}: ${type} without mint`, { network: c.network });
      mintEvents.push({ ...base, kind: 'created', mint, decimals: dec === null ? null : Number(dec), mintAuthority: str(info.mintAuthority), freezeAuthority: str(info.freezeAuthority), authorityType: null, previousAuthority: null, newAuthority: null } satisfies MintEventRecord);
    } else if (type === 'setAuthority' && str(info.mint) && (str(info.authorityType) === 'mintTokens' || str(info.authorityType) === 'freezeAccount')) {
      mintEvents.push({ ...base, kind: 'authority', mint: str(info.mint)!, decimals: null, mintAuthority: null, freezeAuthority: null, authorityType: str(info.authorityType), previousAuthority: str(info.authority) ?? str(info.multisigAuthority), newAuthority: str(info.newAuthority) } satisfies MintEventRecord);
    }
  }

  // trocas e liquidez: só com um programa que não seja de infraestrutura
  const venueId = c.programs.find((p) => catalog.isAmm(p)) ?? c.programs.find((p) => !catalog.isInfra(p) && catalog.get(p)?.kind !== 'aggregator') ?? null;
  if (venueId === null) return;
  const venue = catalog.isAmm(venueId) ? catalog.get(venueId)!.name : null;
  const signers = new Set(c.signers);
  const byOwner = new Map<string, BalanceRecord[]>();
  for (const r of changed) {
    if (r.owner === null || signers.has(r.owner) || r.pre === r.post) continue;
    (byOwner.get(r.owner) ?? byOwner.set(r.owner, []).get(r.owner)!).push(r);
  }
  let n = 0;
  for (const [owner, rows] of byOwner) {
    if (rows.length !== 2 || rows[0]!.mint === rows[1]!.mint) continue; // só o caso inequívoco: exatamente dois cofres, de tokens diferentes
    const legs = rows.map((r) => { const delta = BigInt(r.post) - BigInt(r.pre); return { delta, leg: { vault: r.account, mint: r.mint, amount: String(delta < 0n ? -delta : delta), decimals: r.decimals, reserveAfter: r.post } satisfies PoolLeg }; });
    const pool = [rows[0]!.account, rows[1]!.account].sort().join('+');
    const common = { id: `${c.signature}:${n}`, network: c.network, height: c.height, signature: c.signature, txIndex: c.txIndex, poolOwner: owner, pool, program: venueId, venue, time: c.time };
    const [x, y] = legs as [typeof legs[0], typeof legs[0]];
    if ((x.delta > 0n) !== (y.delta > 0n)) {
      const got = x.delta > 0n ? x : y, paid = x.delta > 0n ? y : x;
      swaps.push({ ...common, trader: c.signers[0] ?? null, sold: got.leg, bought: paid.leg } satisfies SwapRecord);
      n++;
      continue;
    }
    // os dois cofres subiram (depósito) ou desceram (retirada): só vale com AMM conhecido ou com token de participação emitido/queimado junto
    const kind: LiquidityRecord['kind'] = x.delta > 0n ? 'deposit' : 'withdraw';
    const lp = d.transfers.find((t) => t.signature === c.signature && t.kind === (kind === 'deposit' ? 'spl-mint' : 'spl-burn') && t.mint !== null && t.mint !== x.leg.mint && t.mint !== y.leg.mint);
    if (venue === null && !lp) continue;
    liquidity.push({ ...common, kind, provider: c.signers[0] ?? null, legs: [x.leg, y.leg], lpMint: lp?.mint ?? null, lpAmount: lp?.amount ?? null } satisfies LiquidityRecord);
    n++;
  }
}
