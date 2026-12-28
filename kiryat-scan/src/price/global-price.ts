import { asArr, asObj, str } from '../util/json.ts';
import { base58Decode, base58Encode } from '../util/codecs.ts';
import { findProgramAddress } from '../util/solana-pda.ts';
import { ChainIntelError } from '../model/errors.ts';
import { TOKEN_2022_PROGRAM, TOKEN_PROGRAM } from '../indexer/programs.ts';
import { USDC_MINT, USDT_MINT } from '../pools/sources.ts';

/**
 * Kiryat Global Price no Scan: emitido, travado, disponível, circulante, reserva e cobertura de um token com cofre.
 *
 * Leitura PRÓPRIA do Scan, direto da rede (somente leitura): o Scan não consulta a API do Kiryat Bit. Os endereços do
 * cofre são derivados do mint; mint, cofre, tokens travados, reserva e (se houver) o feed do programa kiryat_price são
 * lidos numa única chamada, no mesmo slot. O feed é mostrado AO LADO da leitura do Scan, com a indicação de se batem.
 */
type Read = <T = any>(method: string, params: unknown[]) => Promise<T>;
export type GlobalPriceStatus = 'COVERED' | 'UNDERCOVERED' | 'NO_CIRCULATION' | 'UNVERIFIED' | 'STALE' | 'UNAVAILABLE';

const POOL_DISCRIMINATOR = Buffer.from([241, 154, 109, 4, 17, 177, 109, 188]);
const FEED_DISCRIMINATOR = Buffer.from([189, 103, 252, 23, 152, 35, 243, 156]);
const POOL_LEN = 387, FEED_LEN = 303;
const CASA_FIXED_BPS = 100;
const PRICE_SCALE = 1_000_000_000n;
const FEED_STATUS = ['UNAVAILABLE', 'COVERED', 'UNDERCOVERED', 'NO_CIRCULATION', 'UNVERIFIED'] as const;
const FEED_REASON = [null, 'RESERVE_NOT_OFFICIAL_USD', 'RESERVE_VAULT_FROZEN', 'REDEMPTION_NOT_ONE_TO_ONE', 'NO_TOKENS_IN_CIRCULATION', 'COVERAGE_BELOW_100', 'FEED_INACTIVE'] as const;
const DEFAULT_USD: Record<string, 'USDC' | 'USDT'> = { [USDC_MINT]: 'USDC', [USDT_MINT]: 'USDT' };

const digits = (x: unknown): string | null => { const s = str(x); return s !== null && /^\d+$/.test(s) ? s : null; };
/** Inteiro em unidades mínimas → decimal exato em texto. */
export function units(v: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  return `${v / base}${decimals ? '.' + (v % base).toString().padStart(decimals, '0') : ''}`;
}
const pda = (seeds: (string | Buffer)[], program: string): string | null => findProgramAddress(seeds.map((s) => (typeof s === 'string' ? Buffer.from(s) : s)), program)?.address ?? null;

export interface GlobalPriceFeed {
  account: string;
  program: string;
  status: GlobalPriceStatus;
  statusReason: string | null;
  totalSupply: string;
  lockedInPool: string;
  circulating: string;
  /** Reserva gravada no feed, em unidades do ativo de reserva (USDC/USDT). Não é convertida para dólar. */
  reserveAmount: string | null;
  coveragePercent: string | null;
  redemptionValueUsd: string | null;
  slot: number;
  updatedAt: string;
  ageSlots: number;
  maxAgeSlots: number;
  /** O feed diz o mesmo que as contas do cofre lidas pelo Scan neste slot? */
  matchesScanReading: boolean;
}
export interface GlobalPriceReport {
  network: string;
  mint: string;
  source: 'kiryat-scan-onchain';
  hasVault: boolean;
  status: GlobalPriceStatus;
  statusReason: string | null;
  decimals: number | null;
  /** Emitido. */
  totalSupply: string | null;
  /** Travado no cofre. */
  lockedInPool: string | null;
  /** Disponível para venda: travado e não congelado (zero com o cofre pausado). */
  availableForSale: string | null;
  circulating: string | null;
  /** Saldo da conta de reserva, em unidades do ativo de reserva (`reserveAsset`). Lido na rede. */
  reserveAmount: string | null;
  /** O mesmo saldo em dólar, pela cotação do ativo de reserva (a mesma de /reserves). null sem cotação: nenhum ativo é presumido igual a US$ 1. */
  reserveUsd: string | null;
  reserveAsset: 'USDC' | 'USDT' | null;
  coveragePercent: string | null;
  /** "1.00" somente com cobertura de 100% ou mais E resgate de 1 token por 1 dólar. */
  redemptionValueUsd: string | null;
  sellFeeBps: number | null;
  slot: number | null;
  accounts: { mint: string; vault: string | null; lockedTokens: string | null; reserve: string | null; reserveMint: string | null; vaultProgram: string; feed: string | null };
  /** Feed do programa kiryat_price para este mint. null = programa não configurado nesta rede ou mint não registrado nele. */
  feed: GlobalPriceFeed | null;
  feedProgramConfigured: boolean;
  notice: string;
}
export interface GlobalPriceOptions {
  read: Read;
  /** Programa da plataforma (verum_protocol) desta rede. */
  vaultProgram: string;
  /** Programa kiryat_price desta rede, se existir. */
  priceProgram?: string;
  /** Mints acompanhados por este servidor: fora da lista não há consulta à rede. */
  tracked: () => string[];
  usdMints?: Record<string, 'USDC' | 'USDT'>;
  /** Valor em dólar da reserva do cofre deste mint, pela cotação do ativo de reserva. Sem isto, `reserveUsd` fica null. */
  reserveUsd?: (mint: string) => Promise<string | null>;
  network?: string;
}

const NOTICE = 'Valores lidos pelo Kiryat Scan direto das contas do cofre na rede. A reserva e a cobertura são contadas no ativo de reserva; reserveUsd usa a cotação desse ativo e vem null sem cotação. O valor de resgate só aparece com cobertura de 100% ou mais e resgate de 1 token por 1 dólar; a venda no cofre desconta taxa.';

export class GlobalPrice {
  private readonly o: GlobalPriceOptions;
  private readonly usd: Record<string, 'USDC' | 'USDT'>;
  constructor(o: GlobalPriceOptions) { this.o = o; this.usd = o.usdMints ?? DEFAULT_USD; }

  async report(mint: string): Promise<GlobalPriceReport> {
    const raw = base58Decode(mint);
    if (!raw || raw.length !== 32) throw new ChainIntelError('invalid_input', 'mint must be a 32-byte base58 address');
    if (!this.o.tracked().includes(mint)) throw new ChainIntelError('not_found', 'TOKEN_NOT_TRACKED: this mint is not registered in Kiryat Ident nor listed by the operator');
    const program = this.o.vaultProgram, network = this.o.network ?? 'solana';
    const pool = pda(['mf_pool', Buffer.from(raw)], program);
    const poolBytes = pool ? Buffer.from(base58Decode(pool)!) : null;
    const tokenVault = poolBytes ? pda(['token_vault', poolBytes], program) : null, quoteVault = poolBytes ? pda(['quote_vault', poolBytes], program) : null;
    const feedAddr = this.o.priceProgram ? pda(['feed', Buffer.from(raw)], this.o.priceProgram) : null;
    const base: GlobalPriceReport = {
      network, mint, source: 'kiryat-scan-onchain', hasVault: false, status: 'UNVERIFIED', statusReason: null, decimals: null, totalSupply: null, lockedInPool: null, availableForSale: null, circulating: null,
      reserveAmount: null, reserveUsd: null, reserveAsset: null, coveragePercent: null, redemptionValueUsd: null, sellFeeBps: null, slot: null,
      accounts: { mint, vault: pool, lockedTokens: tokenVault, reserve: quoteVault, reserveMint: null, vaultProgram: program, feed: feedAddr }, feed: null, feedProgramConfigured: !!this.o.priceProgram, notice: NOTICE,
    };
    if (!pool || !tokenVault || !quoteVault) return { ...base, statusReason: 'VAULT_ADDRESS_NOT_DERIVABLE' };

    // tudo no mesmo slot: mint, cofre, tokens travados, reserva e (se configurado) o feed
    const keys = [mint, pool, tokenVault, quoteVault, ...(feedAddr ? [feedAddr] : [])];
    const r = asObj(await this.o.read('getMultipleAccounts', [keys, { encoding: 'jsonParsed', commitment: 'finalized' }]));
    const slotText = digits(asObj(r.context).slot);
    const value = asArr(r.value);
    if (slotText === null || value.length !== keys.length) throw new ChainIntelError('upstream_unavailable', 'the node returned an unusable answer', { retriable: true });
    const slot = Number(slotText);
    const owner = (i: number): string | null => (value[i] === null || value[i] === undefined ? null : str(asObj(value[i]).owner));
    const parsed = (i: number): Record<string, unknown> => asObj(asObj(asObj(value[i]).data).parsed);
    const bytes = (i: number): Buffer | null => { const d = asObj(value[i]).data; return Array.isArray(d) && typeof d[0] === 'string' ? Buffer.from(d[0], 'base64') : null; };
    const isTok = (o: string | null): boolean => o === TOKEN_PROGRAM || o === TOKEN_2022_PROGRAM;
    const fail = (reason: string): GlobalPriceReport => ({ ...base, slot, statusReason: reason });

    // mint
    const mInfo = asObj(parsed(0).info), supplyText = digits(mInfo.supply), dec = typeof mInfo.decimals === 'number' ? mInfo.decimals : null;
    if (!isTok(owner(0)) || str(parsed(0).type) !== 'mint' || supplyText === null || dec === null) return fail('MINT_UNREADABLE');
    // cofre: no endereço derivado, do programa da plataforma, com o layout esperado e deste mint
    if (owner(1) === null) return { ...base, slot, decimals: dec, totalSupply: units(BigInt(supplyText), dec), statusReason: 'NO_VAULT_FOR_THIS_MINT' };
    const p = bytes(1);
    if (owner(1) !== program) return fail('VAULT_WRONG_OWNER');
    if (!p || p.length < POOL_LEN || !p.subarray(0, 8).equals(POOL_DISCRIMINATOR)) return fail('VAULT_BAD_LAYOUT');
    const key = (o: number): string => base58Encode(p.subarray(o, o + 32));
    if (key(72) !== mint) return fail('VAULT_MINT_MISMATCH');
    if (key(136) !== tokenVault || key(168) !== quoteVault) return fail('VAULT_ACCOUNTS_NOT_PDA');
    const quoteMint = key(104), quoteDecimals = p[201]!, paused = p[335] === 1, completed = p[326] === 1, initialPrice = p.readBigUInt64LE(218);
    const sellFeeBps = CASA_FIXED_BPS + p.readUInt16LE(290) + p.readUInt16LE(324);
    if (p[200] !== dec || quoteDecimals > 18) return fail('VAULT_DECIMALS_MISMATCH');
    // tokens travados e reserva: contas de token do mint certo, controladas pelo cofre
    const tv = asObj(parsed(2).info), qv = asObj(parsed(3).info);
    const locked = digits(asObj(tv.tokenAmount).amount), reserve = digits(asObj(qv.tokenAmount).amount);
    if (owner(2) !== owner(0) || str(parsed(2).type) !== 'account' || str(tv.mint) !== mint || str(tv.owner) !== pool || locked === null) return fail('TOKEN_VAULT_INVALID');
    if (!isTok(owner(3)) || str(parsed(3).type) !== 'account' || str(qv.mint) !== quoteMint || str(qv.owner) !== pool || reserve === null) return fail('RESERVE_VAULT_INVALID');
    const total = BigInt(supplyText), lockedN = BigInt(locked), reserveN = BigInt(reserve);
    if (lockedN > total) return fail('SUPPLY_INCONSISTENT');
    const circulating = total - lockedN, frozen = str(tv.state) === 'frozen', reserveFrozen = str(qv.state) === 'frozen';
    const asset = this.usd[quoteMint] ?? null;

    const out: GlobalPriceReport = {
      ...base, hasVault: true, slot, decimals: dec, sellFeeBps, totalSupply: units(total, dec), lockedInPool: units(lockedN, dec), availableForSale: units(frozen || paused ? 0n : lockedN, dec), circulating: units(circulating, dec),
      accounts: { ...base.accounts, reserveMint: quoteMint }, reserveAsset: asset, reserveAmount: asset ? units(reserveN, quoteDecimals) : null,
    };
    let coverageBps: bigint | null = null;
    if (!asset) { out.status = 'UNVERIFIED'; out.statusReason = 'RESERVE_NOT_OFFICIAL_USD'; }
    else if (circulating === 0n) { out.status = 'NO_CIRCULATION'; out.statusReason = 'NO_TOKENS_IN_CIRCULATION'; }
    else {
      // sempre arredondando PARA BAIXO
      coverageBps = (reserveN * 10n ** BigInt(dec) * 10_000n) / (circulating * 10n ** BigInt(quoteDecimals));
      out.coveragePercent = units(coverageBps, 2);
      const oneToOne = sellFeeBps === 0 && !completed && initialPrice === PRICE_SCALE * 10n ** BigInt(quoteDecimals);
      if (reserveFrozen) { out.status = 'UNVERIFIED'; out.statusReason = 'RESERVE_VAULT_FROZEN'; }
      else if (coverageBps < 10_000n) { out.status = 'UNDERCOVERED'; out.statusReason = 'COVERAGE_BELOW_100'; }
      else if (!oneToOne) { out.status = 'UNVERIFIED'; out.statusReason = 'REDEMPTION_NOT_ONE_TO_ONE'; }
      else { out.status = 'COVERED'; out.statusReason = null; out.redemptionValueUsd = '1.00'; }
    }

    // feed do programa kiryat_price (se configurado e registrado): só vale no endereço derivado, do programa certo e deste mint
    const f = feedAddr ? bytes(4) : null;
    if (feedAddr && f && owner(4) === this.o.priceProgram && f.length >= FEED_LEN && f.subarray(0, 8).equals(FEED_DISCRIMINATOR) && base58Encode(f.subarray(8, 40)) === mint) {
      const u = (o: number): bigint => f.readBigUInt64LE(o);
      const fStatus = FEED_STATUS[f[170]!] ?? 'UNAVAILABLE', feedSlot = Number(u(230)), maxAge = Number(u(262));
      const stale = fStatus !== 'UNAVAILABLE' && slot - feedSlot > maxAge;
      const status: GlobalPriceStatus = stale ? 'STALE' : fStatus;
      const notUsd = FEED_REASON[f[171]!] === 'RESERVE_NOT_OFFICIAL_USD';
      out.feed = {
        account: feedAddr, program: this.o.priceProgram!, status, statusReason: stale ? 'DATA_OLDER_THAN_MAX_AGE' : FEED_REASON[f[171]!] ?? null,
        totalSupply: units(u(174), f[168]!), lockedInPool: units(u(182), f[168]!), circulating: units(u(198), f[168]!),
        reserveAmount: notUsd ? null : units(u(206), f[169]!), coveragePercent: f[173] === 1 ? units(u(214), 2) : null,
        redemptionValueUsd: status === 'COVERED' && u(222) > 0n ? units(u(222) / 10_000n, 2) : null,
        slot: feedSlot, updatedAt: new Date(Number(f.readBigInt64LE(238)) * 1000).toISOString(), ageSlots: Math.max(0, slot - feedSlot), maxAgeSlots: maxAge,
        matchesScanReading: u(174) === total && u(182) === lockedN && u(198) === circulating && (notUsd || !asset || u(206) === reserveN),
      };
    }
    // dólar: só com cotação do ativo de reserva. Falha na cotação não derruba a leitura da rede.
    if (asset && this.o.reserveUsd) out.reserveUsd = await this.o.reserveUsd(mint).then((v) => (typeof v === 'string' && /^\d+(\.\d+)?$/.test(v) ? v : null), () => null);
    return out;
  }
}
