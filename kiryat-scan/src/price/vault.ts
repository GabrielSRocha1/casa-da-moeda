import { asArr, asObj, str } from '../util/json.ts';
import { base58Encode } from '../util/codecs.ts';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM, type ProgramCatalog } from '../indexer/programs.ts';
import { ONE } from './math.ts';

/** Discriminador Anchor da conta `Pool` (cofre) do verum_protocol, como consta no IDL do programa. */
const POOL_DISCRIMINATOR = Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]);
/** Posições dos campos da conta `Pool` (IDL do verum_protocol; conferidas com uma conta real da mainnet). */
const AT = { tokenMint: 72, quoteMint: 104, tokenVault: 136, quoteVault: 168, tokenDecimals: 200, quoteDecimals: 201, maxSupply: 202, mintedTotal: 210, initialPrice: 218, feeBps1: 290, feeBps2: 324, mintingCompleted: 326, paused: 335, end: 387 } as const;
/** Parcela fixa da Casa (1%), constante do contrato; as demais vêm do estado do cofre. */
const CASA_FIXED_BPS = 100;
/** Escala do preço no contrato: unidades mínimas do ativo de cotação por 1 token inteiro × 1e9. */
const PRICE_SCALE = 1_000_000_000n;
const digits = (x: unknown): string | null => { const s = str(x); return s !== null && /^\d+$/.test(s) ? s : null; };

/** A política de preço que o CONTRATO do cofre aplica a um token, lida da rede. */
export interface VaultPolicy {
  /** Conta de estado do cofre. */
  pool: string;
  programId: string;
  tokenVault: string;
  quoteVault: string;
  quoteMint: string;
  tokenDecimals: number;
  quoteDecimals: number;
  /** 1 = estoque a preço fixo; 2 = preço = reserva ÷ circulação. */
  phase: 1 | 2;
  paused: boolean;
  feeBps: number;
  initialPriceRaw: string;
  maxSupplyRaw: string;
  supplyRaw: string;
  /** Tokens ainda no cofre (não vendidos). */
  inventoryRaw: string;
  /** Circulação pela regra do contrato: supply − estoque do cofre. */
  circulatingRaw: string;
  /** Saldo do cofre no ativo de cotação. */
  reserveRaw: string;
  /** Preço que o contrato pratica agora: unidades do ativo de cotação por 1 token (30 casas). */
  price: bigint;
  method: 'vault_fixed_price_phase1' | 'vault_reserve_over_circulating_phase2';
  slot: string;
}
export type VaultRead = { state: 'ok'; policy: VaultPolicy } | { state: 'none' } | { state: 'invalid'; reason: string };
type Read = <T = any>(method: string, params: unknown[]) => Promise<T>;

/**
 * Lê a política do cofre a partir de uma conta candidata (o dono da conta de token que guarda o estoque).
 * Nada é presumido: a conta tem de pertencer a um programa da plataforma, ter o discriminador do cofre, apontar para este
 * mint e para esta conta de estoque, e o cofre de cotação tem de ser uma conta de token do mint de cotação, do próprio cofre.
 */
export async function readVaultPolicy(read: Read, catalog: ProgramCatalog, mint: string, candidate: string, tokenAccount: string): Promise<VaultRead> {
  const ai = asObj(await read('getAccountInfo', [candidate, { encoding: 'base64', commitment: 'finalized' }]));
  const v = asObj(ai.value);
  if (ai.value === null || ai.value === undefined) return { state: 'none' };
  const programId = str(v.owner) ?? '';
  if (catalog.get(programId)?.kind !== 'platform') return { state: 'none' };
  const d = Buffer.from(str(asArr(v.data)[0]) ?? '', 'base64');
  if (d.length < AT.end || !d.subarray(0, 8).equals(POOL_DISCRIMINATOR)) return { state: 'none' };
  const key = (o: number): string => base58Encode(d.subarray(o, o + 32));
  if (key(AT.tokenMint) !== mint) return { state: 'invalid', reason: 'vault_points_to_another_mint' };
  if (key(AT.tokenVault) !== tokenAccount) return { state: 'invalid', reason: 'token_vault_mismatch' };
  const quoteMint = key(AT.quoteMint), quoteVault = key(AT.quoteVault);
  const tokenDecimals = d[AT.tokenDecimals]!, quoteDecimals = d[AT.quoteDecimals]!;
  if (tokenDecimals > 18 || quoteDecimals > 18) return { state: 'invalid', reason: 'implausible_decimals' };
  const initial = d.readBigUInt64LE(AT.initialPrice);
  if (initial === 0n) return { state: 'invalid', reason: 'zero_initial_price' };

  // mint, estoque e reserva lidos juntos (mesmo slot)
  const r = asObj(await read('getMultipleAccounts', [[mint, tokenAccount, quoteVault], { encoding: 'jsonParsed', commitment: 'finalized' }]));
  const slot = digits(asObj(r.context).slot);
  const [m, tv, qv] = asArr(r.value).map((a) => ({ owner: str(asObj(a).owner), parsed: asObj(asObj(asObj(a).data).parsed) }));
  const isTok = (o: string | null | undefined): boolean => o === TOKEN_PROGRAM || o === TOKEN_2022_PROGRAM;
  const supply = digits(asObj(m?.parsed.info).supply), mDec = digits(asObj(m?.parsed.info).decimals);
  const tvInfo = asObj(tv?.parsed.info), qvInfo = asObj(qv?.parsed.info);
  const inventory = digits(asObj(tvInfo.tokenAmount).amount), reserve = digits(asObj(qvInfo.tokenAmount).amount), qDec = digits(asObj(qvInfo.tokenAmount).decimals);
  if (slot === null || !isTok(m?.owner) || str(m?.parsed.type) !== 'mint' || supply === null || mDec === null) return { state: 'invalid', reason: 'mint_unreadable' };
  if (Number(mDec) !== tokenDecimals) return { state: 'invalid', reason: 'token_decimals_mismatch' };
  if (!isTok(tv?.owner) || str(tvInfo.mint) !== mint || str(tvInfo.owner) !== candidate || inventory === null) return { state: 'invalid', reason: 'token_vault_not_owned_by_vault' };
  if (!isTok(qv?.owner) || str(qvInfo.mint) !== quoteMint || str(qvInfo.owner) !== candidate || reserve === null || qDec === null) return { state: 'invalid', reason: 'quote_vault_not_owned_by_vault' };
  if (Number(qDec) !== quoteDecimals) return { state: 'invalid', reason: 'quote_decimals_mismatch' };
  if (BigInt(inventory) > BigInt(supply)) return { state: 'invalid', reason: 'inventory_above_supply' };

  const completed = d[AT.mintingCompleted] === 1;
  const circulating = BigInt(supply) - BigInt(inventory);
  // mesma regra do contrato (vault/math.rs → current_price)
  const phase2 = completed && circulating > 0n && BigInt(reserve) > 0n;
  const atomic = phase2 ? (BigInt(reserve) * 10n ** BigInt(tokenDecimals) * PRICE_SCALE) / circulating : initial;
  const price = (atomic * ONE) / (PRICE_SCALE * 10n ** BigInt(quoteDecimals));
  return { state: 'ok', policy: {
    pool: candidate, programId, tokenVault: tokenAccount, quoteVault, quoteMint, tokenDecimals, quoteDecimals,
    phase: phase2 ? 2 : 1, paused: d[AT.paused] === 1, feeBps: CASA_FIXED_BPS + d.readUInt16LE(AT.feeBps1) + d.readUInt16LE(AT.feeBps2),
    initialPriceRaw: String(initial), maxSupplyRaw: String(d.readBigUInt64LE(AT.maxSupply)), supplyRaw: supply, inventoryRaw: inventory,
    circulatingRaw: String(circulating), reserveRaw: reserve, price, method: phase2 ? 'vault_reserve_over_circulating_phase2' : 'vault_fixed_price_phase1', slot,
  } };
}
