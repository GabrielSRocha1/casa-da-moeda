import { eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { cofreFeeConfigs, type CofreFeeConfig, type NewCofreFeeConfig } from '../../db/schema.js';
import { badRequest, conflict } from '../../shared/errors.js';

/**
 * Taxas de Transações da compra do COFRE (mastter_factory / pool).
 *
 * ESPELHA o contrato on-chain, que é IMUTÁVEL: o modelo e a carteira da Casa
 * são definidos UMA vez na criação do pool e nunca mudam. Dois modos:
 *   - 'unica'     → Modo A (fee_mode 0): 5,5% total = 1,5% Casa + 4% distribuição.
 *   - 'evolutiva' → Modo B (fee_mode 1): 1,5% Casa (fixo) + distribuição 4%→8,5%,
 *                   AUTOMÁTICA pelo supply vendido (high-water-mark on-chain).
 *                   Total 5,5%→10% e trava em 10% permanente.
 *   - 'off'       → sem modelo da Casa (o pool usa seu buy_fee_bps atual).
 *
 * A parcela de distribuição PERMANECE na reserva do cofre (aumenta o lastro →
 * preço sobe para todos); só o 1,5% da Casa sai do cofre. Não há degrau manual:
 * o degrau é derivado on-chain do supply vendido. Este registro é write-once.
 */

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CASA_FIXED_BPS = 150; // 1,5% — igual em compra (ambos os modos) e venda
const DIST_BASE_BPS = 400; // 4% — base da distribuição
const FIXED_TOTAL_BPS = CASA_FIXED_BPS + DIST_BASE_BPS; // 5,5%
const EVO_MIN_TOTAL_BPS = FIXED_TOTAL_BPS; // 5,5% no início da escada
const EVO_MAX_TOTAL_BPS = 1000; // 10% — trava permanente

export type CofreFeeModel = 'off' | 'unica' | 'evolutiva';

export interface CofreFeeInput {
  tokenMint: string;
  model: CofreFeeModel;
  casaRecipient?: string | null;
}

export interface EffectiveFee {
  /** bps total fixo; null quando é automática (escada) ou desligado. */
  totalBps: number | null;
  /** parcela fixa da Casa da Moeda (1,5% nos dois modos ativos). */
  casaBps: number;
  /** parcela de distribuição fixa; null quando é automática (escada). */
  holdersBps: number | null;
  /** escada automática pelo supply vendido on-chain. */
  automatic: boolean;
  /** limites da escada (presentes apenas no modo evolutivo). */
  minTotalBps?: number;
  maxTotalBps?: number;
  label: string;
}

/** Taxa efetiva (bps) aplicada na compra do cofre, por modelo. */
export function effectiveFee(cfg: Pick<CofreFeeConfig, 'model'>): EffectiveFee {
  if (cfg.model === 'unica') {
    return {
      totalBps: FIXED_TOTAL_BPS,
      casaBps: CASA_FIXED_BPS,
      holdersBps: DIST_BASE_BPS,
      automatic: false,
      label: '5,5% (1,5% Casa + 4% distribuição)',
    };
  }
  if (cfg.model === 'evolutiva') {
    return {
      totalBps: null,
      casaBps: CASA_FIXED_BPS,
      holdersBps: null,
      automatic: true,
      minTotalBps: EVO_MIN_TOTAL_BPS,
      maxTotalBps: EVO_MAX_TOTAL_BPS,
      label: 'Escada 5,5%→10% (1,5% Casa fixo + 4%→8,5% distribuição, automática por supply vendido)',
    };
  }
  return { totalBps: null, casaBps: 0, holdersBps: 0, automatic: false, label: 'desligado (usa a taxa atual do pool)' };
}

export class CofreFeesService {
  constructor(private readonly db: Database) {}

  private validate(input: CofreFeeInput): void {
    const errs: string[] = [];
    if (!BASE58.test(input.tokenMint)) errs.push('tokenMint: base58 inválido.');
    if (!['off', 'unica', 'evolutiva'].includes(input.model)) errs.push('model: use off | unica | evolutiva.');
    // Ambos os modos ativos cobram o 1,5% da Casa → carteira obrigatória nos dois.
    if (input.model === 'unica' || input.model === 'evolutiva') {
      if (!input.casaRecipient || !BASE58.test(input.casaRecipient)) {
        errs.push('casaRecipient: carteira base58 da Casa da Moeda obrigatória neste modelo.');
      }
    }
    if (errs.length) throw badRequest('INVALID_COFRE_FEE', errs.join(' '));
  }

  async get(tokenMint: string): Promise<CofreFeeConfig & { effective: EffectiveFee }> {
    const [found] = await this.db.select().from(cofreFeeConfigs).where(eq(cofreFeeConfigs.tokenMint, tokenMint)).limit(1);
    const cfg =
      found ??
      ({
        id: '',
        tokenMint,
        model: 'off' as const,
        evoStep: 0,
        casaRecipient: null,
        casaBps: 0,
        holdersBps: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as CofreFeeConfig);
    return { ...cfg, effective: effectiveFee(cfg) };
  }

  /**
   * Grava a configuração de taxa do cofre UMA única vez (imutável, espelhando
   * o on-chain). Qualquer tentativa de regravar o mesmo mint é rejeitada (409).
   */
  async create(input: CofreFeeInput): Promise<CofreFeeConfig & { effective: EffectiveFee }> {
    this.validate(input);
    const isActive = input.model === 'unica' || input.model === 'evolutiva';
    const row: NewCofreFeeConfig = {
      tokenMint: input.tokenMint,
      model: input.model,
      evoStep: 0, // sem degrau manual: a escada é automática on-chain
      casaRecipient: isActive ? input.casaRecipient ?? null : null,
      casaBps: isActive ? CASA_FIXED_BPS : 0,
      holdersBps: isActive ? DIST_BASE_BPS : 0,
      updatedAt: new Date(),
    };
    // onConflictDoNothing torna a imutabilidade segura mesmo sob concorrência:
    // se o mint já tem config, nada é gravado e `returning()` vem vazio.
    const [saved] = await this.db
      .insert(cofreFeeConfigs)
      .values(row)
      .onConflictDoNothing({ target: cofreFeeConfigs.tokenMint })
      .returning();
    if (!saved) {
      throw conflict(
        'COFRE_FEE_IMMUTABLE',
        'As taxas do cofre são imutáveis e já foram definidas para este mint na criação do pool.',
      );
    }
    return { ...saved, effective: effectiveFee(saved) };
  }
}
