// Descoberta de tokens: enumera na rede as contas de cofre do programa da plataforma e confere cada uma.
// Um token só entra no registro como "conferido" se TODAS as contas passarem: dono, layout, mint e endereço derivado.
// Nada é cadastrado à mão e nenhum dado vem de quem consulta a API.
import { createProgramAddress, findProgramAddress, addressToBytes } from '../solana/keys.js';
import {
  METADATA_PROGRAM, POOL_STATE_DISCRIMINATOR, TOKEN_2022_PROGRAM, VAULT_FEE_BPS, VAULT_POOL_DISCRIMINATOR, VAULT_PRICE_SCALE,
  decodeMetadata, decodeMint, decodePoolState, decodeTokenAccount, decodeVaultPool, isTokenProgram, units,
} from '../solana/layouts.js';

/** Dólares oficiais por rede. Fora desta lista a reserva é mostrada só pelo endereço, sem rótulo de dólar. */
export const OFFICIAL_USD = {
  'mainnet-beta': { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT' },
  devnet: {},
};

const metadataAddress = (mint) => findProgramAddress(['metadata', addressToBytes(METADATA_PROGRAM), addressToBytes(mint)], METADATA_PROGRAM).address;

/** Candidato a partir da conta `Pool` do cofre: endereços que PRECISAM bater com os derivados. */
function vaultCandidate(program, acc) {
  const p = decodeVaultPool(acc.data);
  if (!p) return null;
  const mint = addressToBytes(p.tokenMint), pool = addressToBytes(acc.address);
  const derived = createProgramAddress(['mf_pool', mint, Uint8Array.of(p.bump)], program) === acc.address
    && createProgramAddress(['token_vault', pool, Uint8Array.of(p.lockedTokenVaultBump)], program) === p.lockedTokenVault
    && createProgramAddress(['quote_vault', pool, Uint8Array.of(p.reserveVaultBump)], program) === p.reserveVault;
  return {
    emissionPath: 'vault', mint: p.tokenMint, pool: acc.address, state: p, derived, feeVault: null,
    // preço da fase 1: unidades mínimas da reserva por token inteiro × 1e9
    issuancePrice: p.initialPrice % VAULT_PRICE_SCALE === 0n ? units(p.initialPrice / VAULT_PRICE_SCALE, p.reserveDecimals) : null,
    terms: { model: 'fixed_price_vault', buyFeeBps: VAULT_FEE_BPS, sellFeeBps: VAULT_FEE_BPS, phase: p.mintingCompleted ? 2 : 1, buyPaused: p.paused },
    authorities: { vault: p.authority, vaultPending: p.pendingAuthority },
  };
}

/** Candidato a partir da conta `PoolState` do caminho emissor + pool. */
function issuerPoolCandidate(program, acc) {
  const p = decodePoolState(acc.data);
  if (!p) return null;
  const pool = addressToBytes(acc.address);
  const derived = createProgramAddress(['lp_pool', addressToBytes(p.tokenMint), addressToBytes(p.reserveMint), Uint8Array.of(p.bump)], program) === acc.address
    && createProgramAddress(['reserve_vault', pool, Uint8Array.of(p.reserveVaultBump)], program) === p.reserveVault
    && createProgramAddress(['fee_vault', pool, Uint8Array.of(p.feeVaultBump)], program) === p.feeVault;
  return {
    emissionPath: 'issuer_pool', mint: p.tokenMint, pool: acc.address, state: p, derived, feeVault: p.feeVault,
    // preço inicial: unidades mínimas da reserva por token inteiro (sem escala extra)
    issuancePrice: units(p.initialPrice, p.reserveDecimals),
    // pool/math.rs e swaps.rs: a taxa é cobrada só na compra; a venda paga reserva × tokens ÷ circulante, sem desconto
    terms: { model: 'issuer_pool', buyFeeBps: p.buyFeeBps, sellFeeBps: 0, phase: null, buyPaused: p.buyPaused },
    authorities: { pause: p.pauseAuthority, fee: p.feeAuthority, feePending: p.pendingFeeAuthority },
  };
}

/**
 * Uma varredura completa. Devolve { slot, tokens, rejected }.
 * @param {{ rpc: ReturnType<import('../solana/rpc.js').createRpc>, program: string, cluster: string }} o
 */
export async function discover(o) {
  const usd = OFFICIAL_USD[o.cluster] ?? {};
  const [vaults, pools] = await Promise.all([o.rpc.programAccounts(o.program, VAULT_POOL_DISCRIMINATOR), o.rpc.programAccounts(o.program, POOL_STATE_DISCRIMINATOR)]);
  const candidates = [], rejected = [];
  for (const [list, build] of [[vaults, vaultCandidate], [pools, issuerPoolCandidate]]) {
    for (const acc of list) {
      const c = acc.owner === o.program ? build(o.program, acc) : null;
      if (c) candidates.push(c); else rejected.push({ account: acc.address, reason: acc.owner === o.program ? 'LAYOUT_NOT_RECOGNIZED' : 'WRONG_OWNER' });
    }
  }

  // contas de cada candidato, todas lidas no mesmo slot
  const wanted = candidates.flatMap((c) => [c.mint, c.state.lockedTokenVault, c.state.reserveVault, metadataAddress(c.mint)]);
  const { slot, accounts } = wanted.length ? await o.rpc.accounts(wanted) : { slot: await o.rpc.slot(), accounts: [] };

  const tokens = [];
  candidates.forEach((c, i) => {
    const [mintAcc, lockedAcc, reserveAcc, metaAcc] = accounts.slice(i * 4, i * 4 + 4);
    const checks = [];
    const check = (name, ok) => { checks.push({ name, ok: !!ok }); return !!ok; };
    check('accounts_are_derived_addresses', c.derived);
    const mint = mintAcc && isTokenProgram(mintAcc.owner) ? decodeMint(mintAcc.data) : null;
    check('mint_is_initialized_token', mint?.initialized);
    check('mint_decimals_match_vault', mint && mint.decimals === c.state.tokenDecimals);
    const locked = lockedAcc && mintAcc && lockedAcc.owner === mintAcc.owner ? decodeTokenAccount(lockedAcc.data) : null;
    check('locked_token_account_valid', locked && locked.mint === c.mint && locked.owner === c.pool && locked.state !== 0);
    const reserve = reserveAcc && isTokenProgram(reserveAcc.owner) ? decodeTokenAccount(reserveAcc.data) : null;
    check('reserve_account_valid', reserve && reserve.mint === c.state.reserveMint && reserve.owner === c.pool && reserve.state !== 0);
    const meta = metaAcc && metaAcc.owner === METADATA_PROGRAM ? decodeMetadata(metaAcc.data, c.mint) : null;
    const valid = checks.every((k) => k.ok);
    const failed = checks.filter((k) => !k.ok).map((k) => k.name);
    if (!valid) { rejected.push({ account: c.pool, mint: c.mint, reason: 'VALIDATION_FAILED', failed }); return; }
    tokens.push({
      mint: c.mint, emissionPath: c.emissionPath,
      standard: mintAcc.owner === TOKEN_2022_PROGRAM ? 'token-2022' : 'spl-token', tokenProgram: mintAcc.owner, decimals: mint.decimals,
      // nome e símbolo são o que o criador gravou na rede: autodeclarados, não são prova de identidade
      onchainMetadata: meta ? { name: meta.name, symbol: meta.symbol, uri: meta.uri, updateAuthority: meta.updateAuthority } : null,
      contracts: {
        program: o.program, pool: c.pool, lockedTokenVault: c.state.lockedTokenVault, reserveVault: c.state.reserveVault, feeVault: c.feeVault,
        reserveMint: c.state.reserveMint, reserveDecimals: c.state.reserveDecimals, metadata: meta ? metadataAddress(c.mint) : null,
      },
      reserveAsset: usd[c.state.reserveMint] ?? null,
      issuancePrice: c.issuancePrice,
      terms: c.terms,
      authorities: { mint: mint.mintAuthority, freeze: mint.freezeAuthority, ...c.authorities },
      slot,
    });
  });
  // Um mint aparece uma vez. Se houver mais de um cofre para o mesmo mint (o caminho emissor + pool permite um por
  // moeda de reserva), o principal é o do cofre, depois o de menor endereço; os demais ficam listados, não escondidos.
  const byMint = new Map();
  tokens.sort((a, b) => a.mint.localeCompare(b.mint) || (a.emissionPath === 'vault' ? -1 : b.emissionPath === 'vault' ? 1 : 0) || a.contracts.pool.localeCompare(b.contracts.pool));
  for (const t of tokens) {
    const first = byMint.get(t.mint);
    if (first) first.otherPools.push({ pool: t.contracts.pool, emissionPath: t.emissionPath, reserveMint: t.contracts.reserveMint });
    else byMint.set(t.mint, { ...t, otherPools: [] });
  }
  return { slot, tokens: [...byMint.values()], rejected };
}
