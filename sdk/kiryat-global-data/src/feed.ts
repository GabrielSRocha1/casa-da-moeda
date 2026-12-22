/**
 * Kiryat Global Price — leitura e instruções do programa on-chain `kiryat_price` (PURO: sem rede).
 *
 * Decodifica as contas `PriceFeed` (PDA ["feed", mint]) e `Config` (PDA ["config"]) e monta as instruções.
 * Copiado byte a byte para o SDK (sdk/kiryat-global-data/src/feed.ts); um teste garante que são idênticos.
 * Os discriminadores e a ordem das contas vêm do IDL (kiryat-price/idl/kiryat_price.json) — um teste confere.
 */
import { PublicKey, SystemProgram, TransactionInstruction } from '@solana/web3.js';

/** Programa na DEVNET. Não há implantação em mainnet. */
export const KIRYAT_PRICE_DEVNET = '4eVCgnEpfYsoytgGocFpxYwG7NamcNP7HD7M2Bik63hc';
export const BPF_LOADER_UPGRADEABLE = 'BPFLoaderUpgradeab1e11111111111111111111111';
export const FEED_DISCRIMINATOR = [189, 103, 252, 23, 152, 35, 243, 156];
export const CONFIG_DISCRIMINATOR = [155, 12, 170, 224, 30, 250, 204, 130];
export const FEED_SIZE = 303;
const IX = {
  initialize_config: [208, 127, 21, 1, 194, 190, 196, 70], update_config: [29, 158, 252, 191, 10, 83, 219, 99], propose_authority: [20, 148, 236, 198, 76, 119, 99, 142],
  accept_authority: [107, 86, 198, 91, 33, 12, 107, 160], register_mint: [242, 43, 74, 162, 217, 214, 191, 171], set_feed_active: [194, 107, 205, 9, 223, 105, 141, 252], update: [219, 200, 88, 176, 158, 63, 253, 127],
} as const;
export const INSTRUCTION_DISCRIMINATORS: Record<string, readonly number[]> = IX;

/** Status gravado on-chain. STALE não existe na conta: é derivado da idade (slot atual − slot do feed). */
export const FEED_STATUS = ['UNAVAILABLE', 'COVERED', 'UNDERCOVERED', 'NO_CIRCULATION', 'UNVERIFIED'] as const;
export type FeedStatus = (typeof FEED_STATUS)[number];
export const FEED_REASON = [null, 'RESERVE_NOT_OFFICIAL_USD', 'RESERVE_VAULT_FROZEN', 'REDEMPTION_NOT_ONE_TO_ONE', 'NO_TOKENS_IN_CIRCULATION', 'COVERAGE_BELOW_100', 'FEED_INACTIVE'] as const;
/** Códigos de erro do programa (Anchor: 6000 + posição). */
export const PROGRAM_ERRORS = ['Unauthorized', 'InvalidMint', 'VaultWrongOwner', 'VaultBadLayout', 'VaultMintMismatch', 'AddressNotDerived', 'TokenVaultInvalid', 'ReserveVaultInvalid', 'SupplyInconsistent', 'DecimalsOutOfRange', 'InvalidUsdMints', 'InvalidMaxAge', 'NoPendingAuthority', 'AccountMismatch', 'FeedInactive'] as const;

export interface PriceFeed {
  address: string; mint: string; pool: string; tokenVault: string; quoteVault: string; reserveMint: string; tokenDecimals: number; reserveDecimals: number;
  status: FeedStatus; statusReason: string | null; active: boolean; hasCoverage: boolean;
  totalSupply: bigint; lockedInPool: bigint; availableForSale: bigint; circulating: bigint; reserveUsd: bigint;
  /** Centésimos de ponto percentual, arredondado para baixo. null sem circulação ou sem reserva em dólar oficial. */
  coverageBps: bigint | null;
  /** Micro-dólares. null = valor NÃO publicado. */
  redemptionValueUsdMicros: bigint | null;
  slot: number; updatedAt: number; registeredAt: number; updateCount: bigint; maxAgeSlots: number;
}
export interface PriceConfig { address: string; authority: string; pendingAuthority: string | null; vaultProgram: string; usdMints: string[]; maxAgeSlots: number; openUpdates: boolean; feedCount: bigint }

const seed = (s: string): Uint8Array => new TextEncoder().encode(s);
const key = (d: Uint8Array, o: number): string => new PublicKey(d.subarray(o, o + 32)).toBase58();
const u64 = (d: Uint8Array, o: number): bigint => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(d[o + i]!); return v; };
const i64 = (d: Uint8Array, o: number): bigint => BigInt.asIntN(64, u64(d, o));
const le64 = (v: bigint): Uint8Array => { const b = new Uint8Array(8); for (let i = 0; i < 8; i++) b[i] = Number((v >> BigInt(8 * i)) & 0xffn); return b; };
const cat = (...parts: (Uint8Array | readonly number[])[]): Uint8Array => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const DEFAULT_KEY = '11111111111111111111111111111111';

export function feedAddress(priceProgram: string, mint: string): string {
  return PublicKey.findProgramAddressSync([seed('feed'), new PublicKey(mint).toBytes()], new PublicKey(priceProgram))[0].toBase58();
}
export function configAddress(priceProgram: string): string {
  return PublicKey.findProgramAddressSync([seed('config')], new PublicKey(priceProgram))[0].toBase58();
}

/**
 * Decodifica um `PriceFeed`. Devolve null se a conta não for do programa, não tiver o layout esperado,
 * ou não for a PDA do mint que ela mesma declara (conta falsa).
 */
export function decodeFeed(priceProgram: string, address: string, account: { owner: string; data: Uint8Array } | null): PriceFeed | null {
  if (!account || account.owner !== priceProgram) return null;
  const d = account.data;
  if (d.length < FEED_SIZE || FEED_DISCRIMINATOR.some((b, i) => d[i] !== b)) return null;
  const mint = key(d, 8);
  if (feedAddress(priceProgram, mint) !== address) return null;
  const status = FEED_STATUS[d[170]!], hasCoverage = d[173] === 1, redemption = u64(d, 222);
  if (!status) return null;
  return {
    address, mint, pool: key(d, 40), tokenVault: key(d, 72), quoteVault: key(d, 104), reserveMint: key(d, 136), tokenDecimals: d[168]!, reserveDecimals: d[169]!,
    status, statusReason: FEED_REASON[d[171]!] ?? null, active: d[172] === 1, hasCoverage,
    totalSupply: u64(d, 174), lockedInPool: u64(d, 182), availableForSale: u64(d, 190), circulating: u64(d, 198), reserveUsd: u64(d, 206),
    coverageBps: hasCoverage ? u64(d, 214) : null,
    // defesa dupla: mesmo que a conta traga um valor, ele só vale com status COVERED
    redemptionValueUsdMicros: status === 'COVERED' && redemption > 0n ? redemption : null,
    slot: Number(u64(d, 230)), updatedAt: Number(i64(d, 238)), registeredAt: Number(i64(d, 246)), updateCount: u64(d, 254), maxAgeSlots: Number(u64(d, 262)),
  };
}
export function decodeConfig(priceProgram: string, account: { owner: string; data: Uint8Array } | null): PriceConfig | null {
  if (!account || account.owner !== priceProgram) return null;
  const d = account.data;
  if (d.length < 8 + 32 * 7 + 1 + 8 + 1 + 8 + 1 || CONFIG_DISCRIMINATOR.some((b, i) => d[i] !== b)) return null;
  const pending = key(d, 40), count = Math.min(d[232]!, 4);
  return {
    address: configAddress(priceProgram), authority: key(d, 8), pendingAuthority: pending === DEFAULT_KEY ? null : pending, vaultProgram: key(d, 72),
    usdMints: Array.from({ length: count }, (_, i) => key(d, 104 + 32 * i)), maxAgeSlots: Number(u64(d, 233)), openUpdates: d[241] === 1, feedCount: u64(d, 242),
  };
}

/** Dado vencido: passou da idade máxima gravada no próprio feed. Vencido não vale como atual. */
export function isFeedStale(feed: Pick<PriceFeed, 'slot' | 'maxAgeSlots'>, currentSlot: number): boolean {
  return currentSlot - feed.slot > feed.maxAgeSlots;
}
/** Status para exibição: STALE quando venceu; senão o gravado on-chain. */
export function effectiveFeedStatus(feed: PriceFeed, currentSlot: number): FeedStatus | 'STALE' {
  return feed.status !== 'UNAVAILABLE' && isFeedStale(feed, currentSlot) ? 'STALE' : feed.status;
}
/** Nome do erro do programa a partir de um log/mensagem de transação ("custom program error: 0x1770"). */
export function programErrorName(message: string): string | null {
  const m = /custom program error: 0x([0-9a-f]+)/i.exec(message) ?? /"Custom":\s*(\d+)/.exec(message);
  if (!m) return null;
  const code = m[0].includes('0x') ? parseInt(m[1]!, 16) : Number(m[1]);
  return PROGRAM_ERRORS[code - 6000] ?? null;
}

// ───────────────────────── instruções ─────────────────────────
const meta = (pubkey: string, isSigner: boolean, isWritable: boolean) => ({ pubkey: new PublicKey(pubkey), isSigner, isWritable });
const ix = (program: string, keys: ReturnType<typeof meta>[], data: Uint8Array): TransactionInstruction => new TransactionInstruction({ programId: new PublicKey(program), keys, data: data as unknown as TransactionInstruction['data'] });
const vec = (keys: string[]): Uint8Array => cat(Uint8Array.of(keys.length, 0, 0, 0), ...keys.map((k) => new PublicKey(k).toBytes()));
export interface VaultAccounts { mint: string; pool: string; tokenVault: string; quoteVault: string }

/**
 * `update`: recalcula o feed a partir das contas. Quem assina só paga a taxa — não informa nenhum número.
 * Com `open_updates` ligado (padrão), qualquer carteira pode enviar.
 */
export function updateInstruction(priceProgram: string, payer: string, a: VaultAccounts): TransactionInstruction {
  return ix(priceProgram, [meta(payer, true, false), meta(configAddress(priceProgram), false, false), meta(feedAddress(priceProgram, a.mint), false, true), meta(a.mint, false, false), meta(a.pool, false, false), meta(a.tokenVault, false, false), meta(a.quoteVault, false, false)], Uint8Array.from(IX.update));
}
/** Só o upgrade authority do programa consegue enviar; `authority` passa a ser a autoridade administrativa (multisig). */
export function initializeConfigInstruction(priceProgram: string, payer: string, p: { authority: string; vaultProgram: string; usdMints: string[]; maxAgeSlots: number }): TransactionInstruction {
  const programData = PublicKey.findProgramAddressSync([new PublicKey(priceProgram).toBytes()], new PublicKey(BPF_LOADER_UPGRADEABLE))[0].toBase58();
  return ix(priceProgram, [meta(payer, true, true), meta(configAddress(priceProgram), false, true), meta(programData, false, false), meta(SystemProgram.programId.toBase58(), false, false)],
    cat(IX.initialize_config, new PublicKey(p.authority).toBytes(), new PublicKey(p.vaultProgram).toBytes(), vec(p.usdMints), le64(BigInt(p.maxAgeSlots))));
}
export function updateConfigInstruction(priceProgram: string, authority: string, p: { usdMints: string[]; maxAgeSlots: number; openUpdates: boolean }): TransactionInstruction {
  return ix(priceProgram, [meta(authority, true, false), meta(configAddress(priceProgram), false, true)], cat(IX.update_config, vec(p.usdMints), le64(BigInt(p.maxAgeSlots)), Uint8Array.of(p.openUpdates ? 1 : 0)));
}
export function proposeAuthorityInstruction(priceProgram: string, authority: string, newAuthority: string): TransactionInstruction {
  return ix(priceProgram, [meta(authority, true, false), meta(configAddress(priceProgram), false, true)], cat(IX.propose_authority, new PublicKey(newAuthority).toBytes()));
}
export function acceptAuthorityInstruction(priceProgram: string, newAuthority: string): TransactionInstruction {
  return ix(priceProgram, [meta(newAuthority, true, false), meta(configAddress(priceProgram), false, true)], Uint8Array.from(IX.accept_authority));
}
export function registerMintInstruction(priceProgram: string, authority: string, a: VaultAccounts): TransactionInstruction {
  return ix(priceProgram, [meta(authority, true, true), meta(configAddress(priceProgram), false, true), meta(feedAddress(priceProgram, a.mint), false, true), meta(a.mint, false, false), meta(a.pool, false, false), meta(a.tokenVault, false, false), meta(a.quoteVault, false, false), meta(SystemProgram.programId.toBase58(), false, false)], Uint8Array.from(IX.register_mint));
}
export function setFeedActiveInstruction(priceProgram: string, authority: string, mint: string, active: boolean): TransactionInstruction {
  return ix(priceProgram, [meta(authority, true, false), meta(configAddress(priceProgram), false, false), meta(feedAddress(priceProgram, mint), false, true)], cat(IX.set_feed_active, Uint8Array.of(active ? 1 : 0)));
}
