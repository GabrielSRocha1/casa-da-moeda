/**
 * Kiryat Global Data — núcleo PURO (sem rede, sem banco, sem relógio próprio).
 *
 * Recebe os bytes das contas on-chain de um cofre do verum_protocol e devolve supply, travado, circulante,
 * reserva, cobertura e status. Nada aqui é digitado por ninguém: todo número sai das contas lidas, e toda conta
 * é validada (programa dono, mint, PDA derivado) antes de valer.
 *
 * Este arquivo é copiado, byte a byte, para o SDK (sdk/kiryat-global-data/src/core.ts), que refaz a mesma conta
 * direto na Solana. Um teste garante que as duas cópias são idênticas. Só depende de @solana/web3.js (PublicKey).
 */
import { PublicKey } from '@solana/web3.js';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const METADATA_PROGRAM = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
/** Dólares oficiais aceitos como reserva, por rede. Cada unidade conta como 1 dólar: não há oráculo de terceiros. */
export const OFFICIAL_USD_MINTS: Record<string, Record<string, 'USDC' | 'USDT'>> = {
  mainnet: { EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC', Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT' },
  devnet: { '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU': 'USDC' },
};
/** sha256("account:Pool")[0..8] — discriminador Anchor da conta `Pool` do módulo vault. */
export const POOL_DISCRIMINATOR = [241, 154, 109, 4, 17, 177, 109, 188];
export const POOL_ACCOUNT_SIZE = 387;
/** Taxa TOTAL da venda no cofre (constante de código do contrato: 1% Casa + 1% extras). */
export const VAULT_SELL_FEE_BPS: number = 200;
const PRICE_SCALE = 1_000_000_000n;

export type GlobalStatus = 'COVERED' | 'UNDERCOVERED' | 'NO_CIRCULATION' | 'UNVERIFIED' | 'STALE' | 'UNAVAILABLE';
export interface RawAccount { owner: string; data: Uint8Array }
/** Tudo lido no MESMO slot (uma chamada getMultipleAccounts). `null` = a conta não existe. */
export interface ChainRead {
  slot: number;
  mint: RawAccount | null;
  pool: RawAccount | null;
  tokenVault: RawAccount | null;
  quoteVault: RawAccount | null;
  metadata: RawAccount | null;
}
export interface ProofAccounts { program: string; mint: string; pool: string; tokenVault: string; quoteVault: string; metadata: string; reserveMint: string | null }
export interface Check { name: string; ok: boolean; detail?: string }
export interface GlobalComputation {
  status: Exclude<GlobalStatus, 'STALE'>;
  /** Por que o status não é COVERED (null quando é). */
  statusReason: string | null;
  checks: Check[];
  proofAccounts: ProofAccounts;
  decimals: number | null;
  name: string | null;
  symbol: string | null;
  metadataUri: string | null;
  /** Valores em unidades mínimas (inteiros). null quando a leitura não pôde ser validada. */
  raw: { totalSupply: bigint; lockedInPool: bigint; availableForSale: bigint; circulating: bigint; reserve: bigint } | null;
  reserveDecimals: number | null;
  reserveAsset: 'USDC' | 'USDT' | null;
  /** Cobertura em centésimos de ponto percentual, arredondada PARA BAIXO (10000 = 100,00%). null sem circulação. */
  coverageBps: bigint | null;
  redemptionOneToOne: boolean;
  identity: { tokenProgram: string | null; mintAuthority: string | null; freezeAuthority: string | null; updateAuthority: string | null; vaultAuthority: string | null };
  vault: { paused: boolean; frozen: boolean; phase: 1 | 2; initialPrice: bigint; sellFeeBps: number } | null;
}

const b58 = (bytes: Uint8Array): string => new PublicKey(bytes).toBase58();
const u64 = (d: Uint8Array, o: number): bigint => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(d[o + i]!); return v; };
const u32 = (d: Uint8Array, o: number): number => (d[o]! | (d[o + 1]! << 8) | (d[o + 2]! << 16) | (d[o + 3]! << 24)) >>> 0;
const optKey = (d: Uint8Array, o: number): string | null => (u32(d, o) === 1 ? b58(d.subarray(o + 4, o + 36)) : null);

/** Endereços que PRECISAM ser os das contas do cofre deste mint. Derivados, nunca recebidos de fora. */
export function deriveAddresses(programId: string, mint: string): Omit<ProofAccounts, 'reserveMint'> {
  const program = new PublicKey(programId), m = new PublicKey(mint), md = new PublicKey(METADATA_PROGRAM);
  const seed = (s: string): Uint8Array => new TextEncoder().encode(s); // sem Buffer: o SDK também roda no navegador
  const [pool] = PublicKey.findProgramAddressSync([seed('mf_pool'), m.toBytes()], program);
  const [tokenVault] = PublicKey.findProgramAddressSync([seed('token_vault'), pool.toBytes()], program);
  const [quoteVault] = PublicKey.findProgramAddressSync([seed('quote_vault'), pool.toBytes()], program);
  const [metadata] = PublicKey.findProgramAddressSync([seed('metadata'), md.toBytes(), m.toBytes()], md);
  return { program: programId, mint, pool: pool.toBase58(), tokenVault: tokenVault.toBase58(), quoteVault: quoteVault.toBase58(), metadata: metadata.toBase58() };
}

function parseMint(a: RawAccount): { supply: bigint; decimals: number; initialized: boolean; mintAuthority: string | null; freezeAuthority: string | null } | null {
  if (a.data.length < 82) return null;
  return { mintAuthority: optKey(a.data, 0), supply: u64(a.data, 36), decimals: a.data[44]!, initialized: a.data[45] === 1, freezeAuthority: optKey(a.data, 46) };
}
function parseTokenAccount(a: RawAccount): { mint: string; owner: string; amount: bigint; state: number } | null {
  if (a.data.length < 165) return null;
  return { mint: b58(a.data.subarray(0, 32)), owner: b58(a.data.subarray(32, 64)), amount: u64(a.data, 64), state: a.data[108]! };
}
function parsePool(a: RawAccount) {
  const d = a.data;
  if (d.length < POOL_ACCOUNT_SIZE || POOL_DISCRIMINATOR.some((b, i) => d[i] !== b)) return null;
  return {
    authority: b58(d.subarray(8, 40)), tokenMint: b58(d.subarray(72, 104)), quoteMint: b58(d.subarray(104, 136)),
    tokenVault: b58(d.subarray(136, 168)), quoteVault: b58(d.subarray(168, 200)), tokenDecimals: d[200]!, quoteDecimals: d[201]!,
    maxSupply: u64(d, 202), initialPrice: u64(d, 218), mintingCompleted: d[326] === 1, paused: d[335] === 1,
  };
}
/** Metaplex Token Metadata: key u8, updateAuthority 32, mint 32, e três strings (u32 + bytes). */
function parseMetadata(a: RawAccount, mint: string): { name: string; symbol: string; uri: string; updateAuthority: string } | null {
  try {
    const d = a.data;
    if (d.length < 69 || b58(d.subarray(33, 65)) !== mint) return null;
    let o = 65;
    const dec = new TextDecoder();
    const str = (): string => { const len = u32(d, o); o += 4; if (len > 1024 || o + len > d.length) throw new Error('layout'); const s = dec.decode(d.subarray(o, o + len)).replace(/\0+$/g, '').trim(); o += len; return s; };
    return { updateAuthority: b58(d.subarray(1, 33)), name: str(), symbol: str(), uri: str() };
  } catch { return null; }
}

/**
 * Calcula os dados globais de um mint a partir das contas lidas.
 * `cluster` escolhe a lista de dólares oficiais; `usdMints` permite acrescentar (ex.: dólar de teste de outra devnet).
 */
export function compute(programId: string, mint: string, read: ChainRead, o: { cluster: string; usdMints?: Record<string, 'USDC' | 'USDT'>; /** Taxa de venda do contrato lido. Só muda se o contrato mudar; não é configuração. */ sellFeeBps?: number }): GlobalComputation {
  const sellFeeBps = o.sellFeeBps ?? VAULT_SELL_FEE_BPS;
  const addr = deriveAddresses(programId, mint);
  const checks: Check[] = [];
  const check = (name: string, ok: boolean, detail?: string): boolean => { checks.push({ name, ok, ...(detail ? { detail } : {}) }); return ok; };
  const base: GlobalComputation = {
    status: 'UNVERIFIED', statusReason: null, checks, proofAccounts: { ...addr, reserveMint: null }, decimals: null, name: null, symbol: null, metadataUri: null,
    raw: null, reserveDecimals: null, reserveAsset: null, coverageBps: null, redemptionOneToOne: false,
    identity: { tokenProgram: null, mintAuthority: null, freezeAuthority: null, updateAuthority: null, vaultAuthority: null }, vault: null,
  };
  const fail = (reason: string): GlobalComputation => ({ ...base, status: 'UNVERIFIED', statusReason: reason });

  // 1) mint: existe, pertence a um programa de token e está inicializado
  if (!check('mint_exists', !!read.mint)) return fail('MINT_NOT_FOUND');
  const tokenProgram = read.mint!.owner;
  if (!check('mint_owned_by_token_program', tokenProgram === TOKEN_PROGRAM || tokenProgram === TOKEN_2022_PROGRAM, tokenProgram)) return fail('MINT_NOT_A_TOKEN');
  const mi = parseMint(read.mint!);
  if (!check('mint_initialized', !!mi && mi.initialized)) return fail('MINT_NOT_A_TOKEN');
  base.decimals = mi!.decimals;
  base.identity = { ...base.identity, tokenProgram, mintAuthority: mi!.mintAuthority, freezeAuthority: mi!.freezeAuthority };

  // metadados (nome e símbolo): só do PDA derivado, do programa certo e apontando para este mint
  const md = read.metadata && read.metadata.owner === METADATA_PROGRAM ? parseMetadata(read.metadata, mint) : null;
  check('metadata_valid', !!md);
  if (md) { base.name = md.name || null; base.symbol = md.symbol || null; base.metadataUri = md.uri || null; base.identity.updateAuthority = md.updateAuthority; }

  // 2) cofre: PDA derivado, do programa da plataforma, com o layout esperado e apontando para este mint
  if (!check('vault_exists', !!read.pool)) return fail('VAULT_NOT_FOUND');
  if (!check('vault_owned_by_platform_program', read.pool!.owner === programId, read.pool!.owner)) return fail('VAULT_WRONG_OWNER');
  const pool = parsePool(read.pool!);
  if (!check('vault_layout', !!pool)) return fail('VAULT_BAD_LAYOUT');
  if (!check('vault_mint_matches', pool!.tokenMint === mint, pool!.tokenMint)) return fail('VAULT_MINT_MISMATCH');
  if (!check('vault_accounts_are_derived_pdas', pool!.tokenVault === addr.tokenVault && pool!.quoteVault === addr.quoteVault)) return fail('VAULT_ACCOUNTS_NOT_PDA');
  base.identity.vaultAuthority = pool!.authority;
  base.proofAccounts.reserveMint = pool!.quoteMint;

  // 3) conta de tokens travados: do programa de token, do mint certo, controlada pelo cofre
  if (!check('token_vault_exists', !!read.tokenVault)) return fail('TOKEN_VAULT_NOT_FOUND');
  const tv = read.tokenVault!.owner === tokenProgram ? parseTokenAccount(read.tokenVault!) : null;
  if (!check('token_vault_valid', !!tv && tv.mint === mint && tv.owner === addr.pool && tv.state !== 0, tv ? `mint ${tv.mint} dono ${tv.owner}` : read.tokenVault!.owner)) return fail('TOKEN_VAULT_INVALID');

  // 4) conta de reserva: do programa de token, do mint de reserva do cofre, controlada pelo cofre
  if (!check('reserve_vault_exists', !!read.quoteVault)) return fail('RESERVE_VAULT_NOT_FOUND');
  const qOwner = read.quoteVault!.owner;
  const qv = qOwner === TOKEN_PROGRAM || qOwner === TOKEN_2022_PROGRAM ? parseTokenAccount(read.quoteVault!) : null;
  if (!check('reserve_vault_valid', !!qv && qv.mint === pool!.quoteMint && qv.owner === addr.pool && qv.state !== 0, qv ? `mint ${qv.mint} dono ${qv.owner}` : qOwner)) return fail('RESERVE_VAULT_INVALID');

  const frozen = tv!.state === 2;
  const total = mi!.supply, locked = tv!.amount;
  if (!check('supply_consistent', locked <= total, `${locked} > ${total}`)) return fail('SUPPLY_INCONSISTENT');
  const circulating = total - locked;
  const available = frozen || pool!.paused ? 0n : locked;
  base.vault = { paused: pool!.paused, frozen, phase: pool!.mintingCompleted ? 2 : 1, initialPrice: pool!.initialPrice, sellFeeBps };
  base.reserveDecimals = pool!.quoteDecimals;

  // 5) a reserva só conta como dólar se for USDC/USDT oficial desta rede
  const usd = { ...(OFFICIAL_USD_MINTS[o.cluster] ?? {}), ...(o.usdMints ?? {}) };
  const asset = usd[pool!.quoteMint] ?? null;
  if (!check('reserve_is_official_usd', !!asset, pool!.quoteMint)) {
    return { ...base, raw: { totalSupply: total, lockedInPool: locked, availableForSale: available, circulating, reserve: 0n }, status: 'UNVERIFIED', statusReason: 'RESERVE_NOT_OFFICIAL_USD' };
  }
  base.reserveAsset = asset;
  base.raw = { totalSupply: total, lockedInPool: locked, availableForSale: available, circulating, reserve: qv!.amount };
  check('reserve_vault_not_frozen', qv!.state !== 2);

  if (circulating === 0n) return { ...base, status: 'NO_CIRCULATION', statusReason: 'NO_TOKENS_IN_CIRCULATION' };
  // cobertura = dólares de reserva ÷ tokens em circulação (1 token = 1 dólar nominal), sempre arredondando PARA BAIXO
  const coverageBps = (qv!.amount * 10n ** BigInt(mi!.decimals) * 10_000n) / (circulating * 10n ** BigInt(pool!.quoteDecimals));
  base.coverageBps = coverageBps;
  if (qv!.state === 2) return { ...base, status: 'UNVERIFIED', statusReason: 'RESERVE_VAULT_FROZEN' };
  if (coverageBps < 10_000n) return { ...base, status: 'UNDERCOVERED', statusReason: 'COVERAGE_BELOW_100' };
  // Resgate de 1 token por 1 dólar: no cofre a única saída é `sell`, que desconta a taxa. Enquanto houver taxa, não é 1:1.
  const oneToOne = sellFeeBps === 0 && !pool!.mintingCompleted && pool!.initialPrice === PRICE_SCALE * 10n ** BigInt(pool!.quoteDecimals);
  base.redemptionOneToOne = oneToOne;
  if (!oneToOne) return { ...base, status: 'UNVERIFIED', statusReason: 'REDEMPTION_NOT_ONE_TO_ONE' };
  return { ...base, status: 'COVERED', statusReason: null };
}

/** Preço aplicado pelo CONTRATO do cofre (política on-chain, não cotação de mercado), em unidades mínimas da reserva por token inteiro × 1e9. */
export function vaultPriceScaled(c: GlobalComputation): bigint | null {
  if (!c.vault || !c.raw || c.decimals === null) return null;
  if (c.vault.phase === 1 || c.raw.circulating === 0n || c.raw.reserve === 0n) return c.vault.initialPrice;
  return (c.raw.reserve * 10n ** BigInt(c.decimals) * PRICE_SCALE) / c.raw.circulating;
}

/** Inteiro em unidades mínimas → decimal exato em string ("1234.500000"). Nunca passa por float. */
export function units(v: bigint, decimals: number): string {
  const neg = v < 0n, a = neg ? -v : v, base = 10n ** BigInt(decimals);
  const frac = decimals ? '.' + (a % base).toString().padStart(decimals, '0') : '';
  return `${neg ? '-' : ''}${a / base}${frac}`;
}
/** Centésimos de ponto percentual → "100.00". */
export const percent = (bps: bigint): string => units(bps, 2);
