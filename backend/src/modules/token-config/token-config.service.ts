import { eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { tokenConfigs, type NewTokenConfig, type TokenConfig } from '../../db/schema.js';
import { badRequest, conflict, notFound } from '../../shared/errors.js';

/**
 * Serviço do token "customizável" (criador). ADITIVO.
 *
 * Modelo de taxa (Token-2022): a Casa da Moeda SEMPRE recebe 1% (tratado on-chain,
 * fora deste registro). Aqui guardamos apenas a PARCELA DO USUÁRIO (`transferFeeBps`,
 * 0–900 = 0–9%) e as carteiras do usuário (`feeRecipients`, somam 100% da parcela).
 * A taxa total do token é `100 + transferFeeBps`. SPL não tem taxa de token (usa o cofre).
 *
 * Imutáveis após a criação: name, symbol, imageUrl, category, standard.
 */

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const MAX_USER_FEE_BPS = 900; // 9% — a Casa (1%) é cortada à parte, on-chain
const MAX_FEE_WALLETS = 4;
const MAX_BLACKLIST = 500;
const MAX_EXEMPT = 3; // carteiras isentas do anti-baleia (espelha o contrato)

/** Campos imutáveis: qualquer tentativa de alterá-los em update é rejeitada com 409. */
const IMMUTABLE_FIELDS = ['name', 'symbol', 'imageUrl', 'category', 'standard'] as const;

export interface TokenConfigInput {
  name: string;
  symbol: string;
  imageUrl?: string;
  category: 'crypto_currency' | 'utility_token';
  standard: 'spl' | 'token-2022';
  revokeMint: boolean;
  revokeFreeze: boolean;
  revokeUpdate: boolean;
  /** Parcela do USUÁRIO em bps (0–900 = 0–9%). A Casa (1%) é à parte, on-chain. */
  transferFeeBps: number;
  feeRecipients: Array<{ wallet: string; bps: number }>;
  antiWhaleEnabled: boolean;
  maxWalletBps: number;
  maxTxBps: number;
  antiWhaleExempt: string[];
  antiBotEnabled: boolean;
  antiBotWindowBlocks: number;
  blacklistEnabled: boolean;
  blacklist: string[];
  creatorWallet?: string;
}

const byteLen = (s: string) => Buffer.byteLength(s ?? '', 'utf8');

/** Validação de negócio compartilhada (mesmas regras do mint-logic.js do frontend). */
export function validateTokenConfig(cfg: TokenConfigInput): void {
  const errs: string[] = [];

  if (byteLen(cfg.name) < 1 || byteLen(cfg.name) > 32) errs.push('name: 1–32 bytes UTF-8.');
  if (byteLen(cfg.symbol) < 1 || byteLen(cfg.symbol) > 10) errs.push('symbol: 1–10 bytes UTF-8.');
  if (cfg.imageUrl && byteLen(cfg.imageUrl) > 200) errs.push('imageUrl: máx. 200 bytes.');

  // A taxa de transferência do token só existe em Token-2022 (SPL usa o cofre).
  if (cfg.transferFeeBps > 0 && cfg.standard !== 'token-2022') {
    errs.push('A taxa de transferência exige standard "token-2022".');
  }

  if (cfg.transferFeeBps < 0 || cfg.transferFeeBps > MAX_USER_FEE_BPS) {
    errs.push('transferFeeBps: 0–900 (0–9%; a Casa da Moeda recebe 1% à parte).');
  }
  if (cfg.transferFeeBps > 0) {
    if (cfg.feeRecipients.length === 0) errs.push('feeRecipients: obrigatório quando há taxa do usuário.');
    if (cfg.feeRecipients.length > MAX_FEE_WALLETS) errs.push(`feeRecipients: máx. ${MAX_FEE_WALLETS}.`);
    let sum = 0;
    for (const r of cfg.feeRecipients) {
      if (!BASE58.test(r.wallet)) errs.push(`feeRecipients: carteira inválida (${r.wallet}).`);
      if (r.bps < 0 || r.bps > 10000) errs.push('feeRecipients: bps fora de 0–10000.');
      sum += r.bps;
    }
    if (sum !== 10000) errs.push('feeRecipients: a soma dos bps deve ser 10000 (100% da parcela do usuário).');
  } else if (cfg.feeRecipients.length > 0) {
    errs.push('feeRecipients: deve ficar vazio quando a taxa do usuário é 0.');
  }

  if (cfg.antiWhaleEnabled) {
    if (cfg.maxWalletBps <= 0 || cfg.maxWalletBps > 10000) errs.push('maxWalletBps: 1–10000 quando anti-baleia ativa.');
    if (cfg.maxTxBps <= 0 || cfg.maxTxBps > 10000) errs.push('maxTxBps: 1–10000 quando anti-baleia ativa.');
  }
  if (cfg.antiWhaleExempt.length > MAX_EXEMPT) errs.push(`antiWhaleExempt: máx. ${MAX_EXEMPT} carteiras isentas.`);
  for (const w of cfg.antiWhaleExempt) if (!BASE58.test(w)) { errs.push(`antiWhaleExempt: carteira inválida (${w}).`); break; }
  if (cfg.antiBotEnabled && (cfg.antiBotWindowBlocks < 1 || cfg.antiBotWindowBlocks > 1000)) errs.push('antiBotWindowBlocks: 1–1000 quando anti-bot ativo.');
  if (cfg.blacklistEnabled) {
    if (cfg.blacklist.length === 0) errs.push('blacklist: informe ao menos um endereço quando ativa.');
    if (cfg.blacklist.length > MAX_BLACKLIST) errs.push(`blacklist: máx. ${MAX_BLACKLIST} endereços.`);
    for (const a of cfg.blacklist) if (!BASE58.test(a)) { errs.push(`blacklist: endereço inválido (${a}).`); break; }
  }
  if (cfg.creatorWallet && !BASE58.test(cfg.creatorWallet)) errs.push('creatorWallet: base58 inválido.');

  if (errs.length) throw badRequest('INVALID_TOKEN_CONFIG', errs.join(' '));
}

export class TokenConfigService {
  constructor(private readonly db: Database) {}

  async create(input: TokenConfigInput): Promise<TokenConfig> {
    validateTokenConfig(input);
    // Colunas de deflação/reflexão foram descontinuadas: ficam nos defaults do schema.
    const row: NewTokenConfig = {
      name: input.name.trim(),
      symbol: input.symbol.trim(),
      imageUrl: input.imageUrl?.trim() || null,
      imageLocked: true, // imutável a partir da criação
      category: input.category,
      standard: input.standard,
      revokeMint: input.revokeMint,
      revokeFreeze: input.revokeFreeze,
      revokeUpdate: input.revokeUpdate,
      transferFeeBps: input.transferFeeBps,
      feeRecipients: input.transferFeeBps > 0 ? input.feeRecipients : [],
      antiWhaleEnabled: input.antiWhaleEnabled,
      maxWalletBps: input.antiWhaleEnabled ? input.maxWalletBps : 0,
      maxTxBps: input.antiWhaleEnabled ? input.maxTxBps : 0,
      antiWhaleExempt: input.antiWhaleEnabled ? input.antiWhaleExempt : [],
      antiBotEnabled: input.antiBotEnabled,
      antiBotWindowBlocks: input.antiBotEnabled ? input.antiBotWindowBlocks : 0,
      blacklistEnabled: input.blacklistEnabled,
      blacklist: input.blacklistEnabled ? input.blacklist : [],
      creatorWallet: input.creatorWallet ?? null,
      status: 'LOCKED',
    };
    const [created] = await this.db.insert(tokenConfigs).values(row).returning();
    if (!created) throw badRequest('TOKEN_CONFIG_NOT_CREATED', 'Falha ao criar a configuração do token.');
    return created;
  }

  async getById(id: string): Promise<TokenConfig> {
    const [found] = await this.db.select().from(tokenConfigs).where(eq(tokenConfigs.id, id)).limit(1);
    if (!found) throw notFound('TOKEN_CONFIG_NOT_FOUND', 'Configuração de token não encontrada.');
    return found;
  }

  /**
   * Atualiza campos MUTÁVEIS. Qualquer tentativa de alterar campo imutável (nome,
   * símbolo, imagem, categoria, tipo) é rejeitada com 409 — garantindo a imutabilidade.
   */
  async update(id: string, patch: Record<string, unknown>): Promise<TokenConfig> {
    const current = await this.getById(id);

    for (const f of IMMUTABLE_FIELDS) {
      if (f in patch && patch[f] !== undefined && patch[f] !== (current as Record<string, unknown>)[f]) {
        throw conflict('IMMUTABLE_FIELD', `O campo "${f}" é imutável e não pode ser alterado após a criação.`);
      }
    }

    // Reconstrói a config completa (imutáveis do registro atual + mutáveis do patch) e revalida.
    const merged: TokenConfigInput = {
      name: current.name,
      symbol: current.symbol,
      imageUrl: current.imageUrl ?? undefined,
      category: current.category,
      standard: current.standard,
      revokeMint: pick(patch, 'revokeMint', current.revokeMint),
      revokeFreeze: pick(patch, 'revokeFreeze', current.revokeFreeze),
      revokeUpdate: pick(patch, 'revokeUpdate', current.revokeUpdate),
      transferFeeBps: pick(patch, 'transferFeeBps', current.transferFeeBps),
      feeRecipients: pick(patch, 'feeRecipients', current.feeRecipients),
      antiWhaleEnabled: pick(patch, 'antiWhaleEnabled', current.antiWhaleEnabled),
      maxWalletBps: pick(patch, 'maxWalletBps', current.maxWalletBps),
      maxTxBps: pick(patch, 'maxTxBps', current.maxTxBps),
      antiWhaleExempt: pick(patch, 'antiWhaleExempt', current.antiWhaleExempt),
      antiBotEnabled: pick(patch, 'antiBotEnabled', current.antiBotEnabled),
      antiBotWindowBlocks: pick(patch, 'antiBotWindowBlocks', current.antiBotWindowBlocks),
      blacklistEnabled: pick(patch, 'blacklistEnabled', current.blacklistEnabled),
      blacklist: pick(patch, 'blacklist', current.blacklist),
      creatorWallet: current.creatorWallet ?? undefined,
    };
    validateTokenConfig(merged);

    const onchainMint = 'onchainMint' in patch ? (patch.onchainMint as string | null) : undefined;

    const [updated] = await this.db
      .update(tokenConfigs)
      .set({
        revokeMint: merged.revokeMint,
        revokeFreeze: merged.revokeFreeze,
        revokeUpdate: merged.revokeUpdate,
        transferFeeBps: merged.transferFeeBps,
        feeRecipients: merged.transferFeeBps > 0 ? merged.feeRecipients : [],
        antiWhaleEnabled: merged.antiWhaleEnabled,
        maxWalletBps: merged.antiWhaleEnabled ? merged.maxWalletBps : 0,
        maxTxBps: merged.antiWhaleEnabled ? merged.maxTxBps : 0,
        antiWhaleExempt: merged.antiWhaleEnabled ? merged.antiWhaleExempt : [],
        antiBotEnabled: merged.antiBotEnabled,
        antiBotWindowBlocks: merged.antiBotEnabled ? merged.antiBotWindowBlocks : 0,
        blacklistEnabled: merged.blacklistEnabled,
        blacklist: merged.blacklistEnabled ? merged.blacklist : [],
        ...(onchainMint !== undefined ? { onchainMint } : {}),
        updatedAt: new Date(),
      })
      .where(eq(tokenConfigs.id, id))
      .returning();
    if (!updated) throw notFound('TOKEN_CONFIG_NOT_FOUND', 'Configuração de token não encontrada.');
    return updated;
  }
}

function pick<T>(patch: Record<string, unknown>, key: string, fallback: T): T {
  return (key in patch && patch[key] !== undefined ? (patch[key] as T) : fallback);
}
