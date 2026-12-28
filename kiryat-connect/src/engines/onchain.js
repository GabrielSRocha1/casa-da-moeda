// Leitura direta do estado de um token na rede: supply, estoque, reserva, preço do contrato, autoridades.
// Só lê tokens que já estão no registro (um mint desconhecido nunca gera chamada de rede) e confere de novo cada conta.
import { economics } from './economics.js';
import {
  UPGRADEABLE_LOADER, decodeMint, decodeMintExtensions, decodePoolState, decodeProgram, decodeProgramData, decodeTokenAccount,
  decodeVaultPool, isTokenProgram,
} from '../solana/layouts.js';

const fail = (code) => Object.assign(new Error(code), { code });

/**
 * @param {{ rpc: object, program: string, ttlMs?: number, staleMs?: number, programTtlMs?: number, clock?: () => Date }} o
 */
export function createOnchainEngine(o) {
  const ttlMs = o.ttlMs ?? 15_000, staleMs = o.staleMs ?? 10 * 60_000, programTtlMs = o.programTtlMs ?? 5 * 60_000;
  const now = () => (o.clock ? o.clock() : new Date());
  const cache = new Map(), inflight = new Map();
  let program = null;

  const wantedOf = (t) => [t.contracts.pool, t.mint, t.contracts.lockedTokenVault, t.contracts.reserveVault, ...(t.contracts.feeVault ? [t.contracts.feeVault] : [])];
  async function load(t) {
    const { slot, accounts } = await o.rpc.accounts(wantedOf(t));
    return build(t, slot, accounts);
  }
  function build(t, slot, accounts) {
    const k = t.contracts;
    const [poolAcc, mintAcc, lockedAcc, reserveAcc, feeAcc] = accounts;
    if (!poolAcc || poolAcc.owner !== o.program) throw fail('POOL_ACCOUNT_INVALID');
    const state = t.emissionPath === 'vault' ? decodeVaultPool(poolAcc.data) : decodePoolState(poolAcc.data);
    // o estado precisa continuar apontando para as mesmas contas que o registro conferiu
    if (!state || state.tokenMint !== t.mint || state.reserveMint !== k.reserveMint || state.lockedTokenVault !== k.lockedTokenVault || state.reserveVault !== k.reserveVault) throw fail('POOL_STATE_CHANGED');
    const mint = mintAcc && mintAcc.owner === t.tokenProgram ? decodeMint(mintAcc.data) : null;
    if (!mint?.initialized) throw fail('MINT_ACCOUNT_INVALID');
    const token = (acc, owner, ofMint) => {
      const a = acc && acc.owner === owner ? decodeTokenAccount(acc.data) : null;
      return a && a.mint === ofMint && a.owner === k.pool && a.state !== 0 ? a : null;
    };
    const locked = token(lockedAcc, t.tokenProgram, t.mint);
    const reserve = reserveAcc && isTokenProgram(reserveAcc.owner) ? token(reserveAcc, reserveAcc.owner, k.reserveMint) : null;
    if (!locked) throw fail('LOCKED_ACCOUNT_INVALID');
    if (!reserve) throw fail('RESERVE_ACCOUNT_INVALID');
    const fee = k.feeVault && feeAcc && isTokenProgram(feeAcc.owner) ? token(feeAcc, feeAcc.owner, k.reserveMint) : null;
    const vault = t.emissionPath === 'vault';
    const eco = economics({
      path: t.emissionPath, tokenDecimals: mint.decimals, initialPrice: state.initialPrice, mintingCompleted: state.mintingCompleted,
      supply: mint.supply, locked: locked.amount, reserve: reserve.amount, circulatingAccounted: state.circulatingSupply, reserveAccounted: state.reserveBalance,
    });
    return {
      slot, readAt: now().toISOString(), path: t.emissionPath, decimals: mint.decimals, reserveDecimals: state.reserveDecimals,
      supply: mint.supply, locked: locked.amount, reserve: reserve.amount, ...eco,
      phase: vault ? (state.mintingCompleted ? 2 : 1) : null,
      buyPaused: vault ? state.paused : state.buyPaused,
      buyFeeBps: vault ? eco.sellFeeBps : state.buyFeeBps,
      // caminho emissor + pool: contabilidade do próprio contrato, para comparar com os saldos reais
      accounted: vault ? null : { reserve: state.reserveBalance, circulating: state.circulatingSupply, fees: state.feeBalance, totalSupply: state.totalSupply },
      feeVaultBalance: fee ? fee.amount : null,
      // regra do contrato: supply = estoque do cofre + circulante
      supplyConsistent: vault ? true : mint.supply === locked.amount + state.circulatingSupply,
      authorities: {
        mint: mint.mintAuthority, freeze: mint.freezeAuthority,
        ...(vault ? { vault: state.authority, vaultPending: state.pendingAuthority } : { pause: state.pauseAuthority, fee: state.feeAuthority, feePending: state.pendingFeeAuthority }),
      },
      extensions: decodeMintExtensions(mintAcc.data),
    };
  }

  /** { state: 'ok'|'stale'|'unavailable', snapshot, reason } — nunca lança. */
  async function read(t) {
    const hit = cache.get(t.mint), age = hit ? now().getTime() - hit.at : Infinity;
    if (hit && age < ttlMs) return { state: 'ok', snapshot: hit.snapshot };
    let p = inflight.get(t.mint);
    if (!p) { p = load(t).finally(() => inflight.delete(t.mint)); inflight.set(t.mint, p); }
    try {
      const snapshot = await p;
      cache.set(t.mint, { snapshot, at: now().getTime() });
      return { state: 'ok', snapshot };
    } catch (err) {
      const reason = err?.code ?? 'ONCHAIN_READ_FAILED';
      // erro de rede: vale o último dado, marcado como antigo. Estado incoerente na rede: não se publica nada.
      const transport = String(reason).startsWith('RPC_');
      if (hit && transport && age < staleMs) return { state: 'stale', snapshot: hit.snapshot, reason };
      return { state: 'unavailable', snapshot: null, reason };
    }
  }

  /**
   * Vários tokens de uma vez: todas as contas que faltam vão num pedido só (em blocos de 100), no mesmo slot.
   * Devolve, na ordem, o mesmo formato de `read`.
   */
  async function readMany(tokens) {
    const t0 = now().getTime();
    const need = tokens.filter((t) => { const hit = cache.get(t.mint); return !hit || t0 - hit.at >= ttlMs; });
    let failure = null;
    if (need.length) {
      try {
        const lists = need.map(wantedOf);
        const { slot, accounts } = await o.rpc.accounts(lists.flat());
        let i = 0;
        for (const [n, t] of need.entries()) {
          const slice = accounts.slice(i, i + lists[n].length); i += lists[n].length;
          try { cache.set(t.mint, { snapshot: build(t, slot, slice), at: now().getTime() }); }
          catch (err) { cache.delete(t.mint); (failure ??= new Map()).set(t.mint, err?.code ?? 'ONCHAIN_READ_FAILED'); }
        }
      } catch (err) { failure = err?.code ?? 'ONCHAIN_READ_FAILED'; }
    }
    return tokens.map((t) => {
      const hit = cache.get(t.mint), age = hit ? now().getTime() - hit.at : Infinity;
      if (hit && age < ttlMs) return { state: 'ok', snapshot: hit.snapshot };
      const reason = failure instanceof Map ? failure.get(t.mint) : failure;
      if (hit && typeof failure === 'string' && age < staleMs) return { state: 'stale', snapshot: hit.snapshot, reason };
      return { state: 'unavailable', snapshot: null, reason: reason ?? 'ONCHAIN_READ_FAILED' };
    });
  }

  /** Quem pode atualizar o programa da plataforma. { state, upgradeable, upgradeAuthority, lastDeploySlot } */
  async function programInfo() {
    if (program && now().getTime() - program.at < programTtlMs) return program.value;
    try {
      const { accounts: [acc] } = await o.rpc.accounts([o.program]);
      let value;
      if (!acc) throw fail('PROGRAM_NOT_FOUND');
      if (acc.owner !== UPGRADEABLE_LOADER) value = { state: 'ok', upgradeable: false, upgradeAuthority: null, lastDeploySlot: null };
      else {
        const ref = decodeProgram(acc.data);
        if (!ref) throw fail('PROGRAM_LAYOUT_NOT_RECOGNIZED');
        const { accounts: [dataAcc] } = await o.rpc.accounts([ref.programData]);
        const data = dataAcc && dataAcc.owner === UPGRADEABLE_LOADER ? decodeProgramData(dataAcc.data) : null;
        if (!data) throw fail('PROGRAM_LAYOUT_NOT_RECOGNIZED');
        value = { state: 'ok', upgradeable: data.upgradeAuthority !== null, upgradeAuthority: data.upgradeAuthority, lastDeploySlot: data.lastDeploySlot.toString() };
      }
      program = { value, at: now().getTime() };
      return value;
    } catch (err) {
      if (program) return { ...program.value, state: 'stale' };
      return { state: 'unavailable', reason: err?.code ?? 'ONCHAIN_READ_FAILED', upgradeable: null, upgradeAuthority: null, lastDeploySlot: null };
    }
  }

  return { read, readMany, programInfo };
}
