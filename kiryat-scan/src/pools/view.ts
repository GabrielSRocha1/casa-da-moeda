import { ChainIntelError } from '../model/errors.ts';
import { POOL_NOTICE, POOL_STATUS_INFO, priceChanges, type Breakdown, type PoolDiscovery, type PoolRecord, type TokenPools } from './discovery.ts';

const units = (raw: string, dec: number): string => { const s = raw.padStart(dec + 1, '0'); const f = dec ? s.slice(s.length - dec).replace(/0+$/, '') : ''; return s.slice(0, s.length - dec) + (f ? '.' + f : ''); };
const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Pool como a API o entrega: as reservas e o programa vêm da rede; preço/valor em dólar de terceiros vêm rotulados com a fonte. */
export function poolView(p: PoolRecord, full = false): Record<string, unknown> {
  const ops = p.operations.slice().reverse();
  return {
    poolId: p.poolId, network: p.network, protocol: p.protocol, programId: p.programId, model: p.model, sources: p.sources, firstSeenAt: p.firstSeenAt,
    validation: { origin: 'onchain', finality: 'finalized', slot: p.slot, checkedAt: p.checkedAt, stale: p.stale, checks: ['pool account exists', 'owner is the expected AMM program', 'both mints are in the pool state', 'one vault per mint referenced by the pool state'] },
    reserves: { origin: 'onchain', token: p.token, counter: p.counter, vaultAuthority: p.vaultAuthority, note: 'Saldo dos cofres do pool (inclui taxas ainda não recolhidas).' },
    price: { unit: 'unidades do outro ativo por 1 unidade do token', fromReserves: p.price.fromReserves, fromReservesNote: p.model === 'constant-product' ? null : 'Em pool de liquidez concentrada o preço não é a razão entre os cofres.', external: p.price.external, divergencePct: p.price.divergencePct },
    liquidityUsd: p.liquidityUsd, volume24hUsd: p.volume24hUsd,
    operations: ops.slice(0, full ? 100 : 10),
    priceChanges: priceChanges(p).slice(0, full ? 100 : 10),
    liquidityHistory: { events: ops.filter((o) => o.kind === 'add_liquidity' || o.kind === 'remove_liquidity').slice(0, full ? 100 : 10), reserveReadings: p.history.slice().reverse().slice(0, full ? 100 : 10) },
  };
}
export function breakdownView(b: Breakdown | null): Record<string, unknown> | null {
  if (!b) return null;
  const u = (raw: string): { raw: string; amount: string } => ({ raw, amount: units(raw, b.decimals) });
  return {
    origin: 'onchain', slot: b.slot, decimals: b.decimals, holdersSource: b.holdersSource,
    totalSupply: u(b.supply),
    poolLiquidity: { ...u(b.ammPools), meaning: 'Saldo do token nos cofres de pools AMM conferidos. É a única parcela que é liquidez de negociação.' },
    platformVaultReserves: { ...u(b.platformVaults), meaning: 'Saldo em contas controladas por programa da plataforma (cofre). NÃO é liquidez de negociação.' },
    walletBalances: { ...u(b.wallets), meaning: 'Saldo em contas cujo dono é uma carteira comum.' },
    otherPrograms: { ...u(b.otherPrograms), meaning: 'Saldo em contas controladas por outros programas (não identificados como AMM nem como a plataforma).' },
    unknownOwners: { ...u(b.unknownOwners), meaning: 'Saldo em contas cujo dono não tem conta própria na rede (não dá para classificar).' },
    notExamined: { ...u(b.notExamined), meaning: 'Supply em contas fora das maiores examinadas.' },
    note: 'Cada conta de token entra em uma única categoria; as categorias somam o supply total. Nada é somado duas vezes.',
    accounts: b.accounts.map((a) => ({ ...a, amount: units(a.raw, b.decimals) })),
  };
}
export function tokenPoolsView(t: TokenPools): Record<string, unknown> {
  return {
    assetId: t.assetId, network: t.network, mint: t.mint, official: t.official, identityStatus: t.identityStatus,
    status: t.status, statusMeaning: POOL_STATUS_INFO[t.status], stale: t.stale, checkedAt: t.checkedAt, sources: t.sources,
    pools: t.pools.map((p) => poolView(p)), rejected: t.rejected, assets: breakdownView(t.breakdown), notice: POOL_NOTICE,
  };
}
/** Fachada de leitura usada pelas rotas. */
export class PoolsView {
  private readonly d: PoolDiscovery;
  constructor(d: PoolDiscovery) { this.d = d; }
  async token(mint: string): Promise<Record<string, unknown>> { return tokenPoolsView(await this.d.ensure(mint)); }
  pool(poolId: string): Record<string, unknown> {
    if (!B58.test(poolId)) throw new ChainIntelError('invalid_address', 'pool id is not a valid Solana address');
    const r = this.d.pool(poolId);
    if (!r) throw new ChainIntelError('not_found', 'POOL_NOT_FOUND: no validated pool with this id');
    return { ...poolView(r.pool, true), token: { assetId: r.token.assetId, mint: r.token.mint, official: r.token.official, identityStatus: r.token.identityStatus }, notice: POOL_NOTICE };
  }
  list(): Record<string, unknown> {
    return { items: this.d.list().map((t) => ({ assetId: t.assetId, mint: t.mint, official: t.official, identityStatus: t.identityStatus, status: t.status, stale: t.stale, checkedAt: t.checkedAt, pools: t.pools.map((p) => ({ poolId: p.poolId, protocol: p.protocol, counterMint: p.counter.mint, tokenReserve: p.token.amount, counterReserve: p.counter.amount, priceFromReserves: p.price.fromReserves })) })), sync: this.d.status(), notice: POOL_NOTICE };
  }
  status(): ReturnType<PoolDiscovery['status']> { return this.d.status(); }
}
