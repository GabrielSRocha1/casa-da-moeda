import { sql } from 'drizzle-orm';
import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { users } from './schema.js';

/**
 * KUSP — Kiryat Universal Stablecoin Protocol (modelo de dados).
 *
 * Camada ADITIVA sobre o schema existente: nenhuma tabela/enum anterior é alterada.
 * Convenções herdadas de schema.ts: NUMERIC para dinheiro (aritmética em BigInt,
 * ver src/shared/money.ts), timestamps com timezone, trilhas de evento append-only.
 *
 * Separação de conceitos central do protocolo:
 *   - preço de referência ≠ preço de mercado ≠ cobertura ≠ direito de resgate;
 *   - total supply ≠ circulating supply ≠ inventário do cofre ≠ bloqueado/custódia;
 *   - liquidez imediata ≠ investimento resgatável ≠ investimento a vencer;
 *   - rendimento recebido ≠ rendimento estimado;
 *   - dado declarado ≠ atestado ≠ auditado.
 */

// ---------------------------------------------------------------- Enums
export const kuspAssetStatusEnum = pgEnum('kusp_asset_status', ['DRAFT', 'ACTIVE', 'PAUSED', 'RETIRED']);
export const kuspChainFamilyEnum = pgEnum('kusp_chain_family', ['solana', 'evm', 'other']);
export const kuspChainStatusEnum = pgEnum('kusp_chain_status', ['ACTIVE', 'DEGRADED', 'DISABLED']);
export const kuspDeploymentStatusEnum = pgEnum('kusp_deployment_status', ['PLANNED', 'ACTIVE', 'PAUSED', 'RETIRED']);
export const kuspPriceStatusEnum = pgEnum('kusp_price_status', ['VALID', 'STALE', 'REVOKED']);
export const kuspVerificationLevelEnum = pgEnum('kusp_verification_level', ['DECLARED', 'ATTESTED', 'AUDITED']);
export const kuspMovementDirectionEnum = pgEnum('kusp_movement_direction', ['IN', 'OUT']);
export const kuspMovementKindEnum = pgEnum('kusp_movement_kind', [
  'DEPOSIT',
  'WITHDRAWAL',
  'TRANSFER',
  'YIELD',
  'FEE',
  'REDEMPTION_PAYOUT',
  'ADJUSTMENT',
]);
export const kuspMovementStatusEnum = pgEnum('kusp_movement_status', ['PENDING', 'CONFIRMED', 'RECONCILED', 'REJECTED']);
export const kuspInvestmentStatusEnum = pgEnum('kusp_investment_status', ['ACTIVE', 'MATURED', 'REDEEMED', 'DEFAULTED']);
export const kuspLiquidityClassEnum = pgEnum('kusp_liquidity_class', ['IMMEDIATE', 'SCHEDULED', 'AT_MATURITY']);
export const kuspRateTypeEnum = pgEnum('kusp_rate_type', ['CONTRACTED', 'ESTIMATED']);
export const kuspInvestmentEventKindEnum = pgEnum('kusp_investment_event_kind', [
  'APPLY',
  'REDEEM',
  'YIELD_RECEIVED',
  'FEE',
  'MARK',
  'MATURITY',
]);
export const kuspRedemptionStatusEnum = pgEnum('kusp_redemption_status', [
  'REQUESTED',
  'IN_REVIEW',
  'AWAITING_APPROVAL',
  'AWAITING_LIQUIDITY',
  'APPROVED',
  'PROCESSING',
  'PAID',
  'REJECTED',
  'CANCELLED',
  'INVESTIGATING',
]);
export const kuspRoleEnum = pgEnum('kusp_role', [
  'SUPERADMIN',
  'FINANCE_ADMIN',
  'TREASURY_MANAGER',
  'RESERVE_MANAGER',
  'INVESTMENT_MANAGER',
  'REDEMPTION_OPERATOR',
  'AUDITOR',
  'ANALYST',
  'ISSUER_CLIENT',
]);
export const kuspAlertSeverityEnum = pgEnum('kusp_alert_severity', ['INFO', 'WARNING', 'HIGH', 'CRITICAL']);
export const kuspAlertStatusEnum = pgEnum('kusp_alert_status', ['OPEN', 'ACKNOWLEDGED', 'RESOLVED']);
export const kuspExceptionStatusEnum = pgEnum('kusp_exception_status', ['OPEN', 'INVESTIGATING', 'RESOLVED']);
export const kuspApprovalStatusEnum = pgEnum('kusp_approval_status', ['PENDING', 'APPROVED', 'REJECTED', 'EXECUTED', 'EXPIRED']);
export const kuspIssuerStatusEnum = pgEnum('kusp_issuer_status', ['PENDING_KYB', 'ACTIVE', 'SUSPENDED']);
export const kuspBankAccountStatusEnum = pgEnum('kusp_bank_account_status', ['PENDING_VERIFICATION', 'VERIFIED', 'SUSPENDED']);

// ---------------------------------------------------------------- Emissores (KYB)
export const kuspIssuers = pgTable('kusp_issuers', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 160 }).notNull(),
  /** CNPJ/CPF ou identificador estrangeiro — só dígitos/caracteres do documento. */
  document: varchar('document', { length: 32 }).notNull(),
  documentType: varchar('document_type', { length: 16 }).notNull().default('cnpj'),
  country: varchar('country', { length: 2 }).notNull().default('BR'),
  contactEmail: varchar('contact_email', { length: 254 }),
  status: kuspIssuerStatusEnum('status').notNull().default('PENDING_KYB'),
  /** Resultado/documentos da verificação KYB (nunca inventado: vazio até existir). */
  kyb: jsonb('kyb').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('kusp_issuers_document_uq').on(t.document)]);

// ---------------------------------------------------------------- Token Registry
/**
 * Identidade GLOBAL de cada stablecoin (um registro por ativo, mesmo que exista
 * em várias redes — os contratos por rede ficam em kusp_asset_deployments).
 */
export const kuspAssets = pgTable('kusp_assets', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Código global único do ativo (ex.: "KUSD-001"). */
  assetCode: varchar('asset_code', { length: 40 }).notNull(),
  name: varchar('name', { length: 80 }).notNull(),
  symbol: varchar('symbol', { length: 12 }).notNull(),
  decimals: integer('decimals').notNull().default(6),
  description: text('description'),
  iconUrl: text('icon_url'),
  issuerId: uuid('issuer_id').references(() => kuspIssuers.id),
  status: kuspAssetStatusEnum('status').notNull().default('DRAFT'),

  /** Política contratual: preço de referência (ex.: 1.00) e moeda (ex.: USD). */
  referencePrice: numeric('reference_price', { precision: 24, scale: 8 }).notNull().default('1'),
  referenceCurrency: varchar('reference_currency', { length: 8 }).notNull().default('USD'),
  /** O titular tem direito contratual de resgate ao preço de referência? */
  redeemable: boolean('redeemable').notNull().default(true),
  /** Supply máximo quando a política limita (null = sem teto). */
  maxSupply: numeric('max_supply', { precision: 38, scale: 0 }),

  /** Políticas (emissão, resgate, reservas) versionadas em JSON — texto contratual fica em documentos. */
  issuancePolicy: jsonb('issuance_policy').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  redemptionPolicy: jsonb('redemption_policy').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),

  /** Vínculo opcional com a tabela `tokens` legada (símbolo) para reuso do feed de preço. */
  legacyTokenSymbol: varchar('legacy_token_symbol', { length: 10 }),

  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('kusp_assets_code_uq').on(t.assetCode),
  index('kusp_assets_symbol_idx').on(t.symbol),
]);

/** Histórico de alterações do registro (append-only; versões do ativo). */
export const kuspAssetRevisions = pgTable('kusp_asset_revisions', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetId: uuid('asset_id').notNull().references(() => kuspAssets.id, { onDelete: 'cascade' }),
  version: integer('version').notNull(),
  changedBy: varchar('changed_by', { length: 254 }).notNull(),
  changes: jsonb('changes').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('kusp_asset_revisions_asset_idx').on(t.assetId)]);

// ---------------------------------------------------------------- Multichain
export const kuspChains = pgTable('kusp_chains', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Chave estável (ex.: "solana-mainnet", "solana-devnet", "ethereum-1"). */
  key: varchar('key', { length: 40 }).notNull(),
  name: varchar('name', { length: 60 }).notNull(),
  family: kuspChainFamilyEnum('family').notNull(),
  /** Referência nativa da rede (genesis hash, chainId EVM, etc.). */
  chainRef: varchar('chain_ref', { length: 100 }),
  explorerUrl: text('explorer_url'),
  status: kuspChainStatusEnum('status').notNull().default('ACTIVE'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('kusp_chains_key_uq').on(t.key)]);

export const kuspRpcEndpoints = pgTable('kusp_rpc_endpoints', {
  id: uuid('id').primaryKey().defaultRandom(),
  chainId: uuid('chain_id').notNull().references(() => kuspChains.id, { onDelete: 'cascade' }),
  url: text('url').notNull(),
  priority: integer('priority').notNull().default(100),
  enabled: boolean('enabled').notNull().default(true),
  lastCheckedAt: timestamp('last_checked_at', { withTimezone: true }),
  lastLatencyMs: integer('last_latency_ms'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('kusp_rpc_endpoints_chain_idx').on(t.chainId)]);

/**
 * Contrato/mint OFICIAL de um ativo em uma rede. O mesmo endereço NUNCA é
 * presumido válido em outra rede: 1 linha por (ativo, rede).
 */
export const kuspAssetDeployments = pgTable('kusp_asset_deployments', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetId: uuid('asset_id').notNull().references(() => kuspAssets.id, { onDelete: 'cascade' }),
  chainId: uuid('chain_id').notNull().references(() => kuspChains.id),
  /** Mint (Solana) ou endereço do contrato (EVM). */
  contractAddress: varchar('contract_address', { length: 100 }).notNull(),
  tokenStandard: varchar('token_standard', { length: 20 }).notNull().default('token-2022'),
  decimals: integer('decimals').notNull(),
  /** Rede canônica: o supply global é ancorado nela (evita dupla contagem multichain). */
  isCanonical: boolean('is_canonical').notNull().default(false),
  status: kuspDeploymentStatusEnum('status').notNull().default('ACTIVE'),
  /** Endereço do cofre/tesouraria on-chain (inventário não circulante), quando conhecido. */
  treasuryAddress: varchar('treasury_address', { length: 100 }),
  deployedAt: timestamp('deployed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('kusp_deployments_asset_chain_uq').on(t.assetId, t.chainId),
  index('kusp_deployments_contract_idx').on(t.contractAddress),
]);

/**
 * Fotografia do supply (por rede e consolidada). Fonte da verdade da separação:
 * total ≠ circulante ≠ inventário do cofre ≠ bloqueado. Append-only.
 */
export const kuspSupplySnapshots = pgTable('kusp_supply_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetId: uuid('asset_id').notNull().references(() => kuspAssets.id, { onDelete: 'cascade' }),
  /** null = consolidado multichain. */
  deploymentId: uuid('deployment_id').references(() => kuspAssetDeployments.id),
  totalSupply: numeric('total_supply', { precision: 38, scale: 0 }).notNull(),
  circulatingSupply: numeric('circulating_supply', { precision: 38, scale: 0 }).notNull(),
  treasuryInventory: numeric('treasury_inventory', { precision: 38, scale: 0 }).notNull().default('0'),
  lockedSupply: numeric('locked_supply', { precision: 38, scale: 0 }).notNull().default('0'),
  custodySupply: numeric('custody_supply', { precision: 38, scale: 0 }).notNull().default('0'),
  /** 'onchain' (lido da rede) | 'manual' (declarado) — nunca apresentar manual como verificado. */
  source: varchar('source', { length: 20 }).notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('kusp_supply_snapshots_asset_idx').on(t.assetId, t.capturedAt)]);

// ---------------------------------------------------------------- Universal Price Oracle
/**
 * Publicações de PREÇO DE REFERÊNCIA (não é preço de mercado). Cada publicação é
 * assinada (Ed25519) quando há chave configurada; sem chave, fica como DECLARED
 * no nível de verificação e sem assinatura — nunca se inventa assinatura.
 */
export const kuspPricePublications = pgTable('kusp_price_publications', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetId: uuid('asset_id').notNull().references(() => kuspAssets.id, { onDelete: 'cascade' }),
  price: numeric('price', { precision: 24, scale: 8 }).notNull(),
  currency: varchar('currency', { length: 8 }).notNull().default('USD'),
  /** Origem do dado (ex.: 'policy' = política contratual; 'manual'; 'feed:<nome>'). */
  source: varchar('source', { length: 60 }).notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull().defaultNow(),
  validUntil: timestamp('valid_until', { withTimezone: true }),
  /** sha256 do payload canônico assinado. */
  payloadHash: varchar('payload_hash', { length: 64 }),
  /** Assinatura Ed25519 (hex) e chave pública (base58) — null quando não assinado. */
  signature: varchar('signature', { length: 128 }),
  signerPubkey: varchar('signer_pubkey', { length: 64 }),
  status: kuspPriceStatusEnum('status').notNull().default('VALID'),
  publishedBy: varchar('published_by', { length: 254 }).notNull(),
}, (t) => [index('kusp_price_publications_asset_idx').on(t.assetId, t.publishedAt)]);

// ---------------------------------------------------------------- Treasury Manager
export const kuspBankAccounts = pgTable('kusp_bank_accounts', {
  id: uuid('id').primaryKey().defaultRandom(),
  institution: varchar('institution', { length: 120 }).notNull(),
  institutionCountry: varchar('institution_country', { length: 2 }).notNull().default('BR'),
  agency: varchar('agency', { length: 20 }),
  accountNumber: varchar('account_number', { length: 40 }).notNull(),
  currency: varchar('currency', { length: 8 }).notNull(),
  holderName: varchar('holder_name', { length: 160 }).notNull(),
  /** Documento do titular (CNPJ/CPF, só dígitos) — titularidade NUNCA é presumida. */
  holderDocument: varchar('holder_document', { length: 32 }).notNull(),
  status: kuspBankAccountStatusEnum('status').notNull().default('PENDING_VERIFICATION'),
  /** Como a titularidade foi verificada (quem, quando, com qual documento). */
  verificationNote: text('verification_note'),
  verifiedBy: varchar('verified_by', { length: 254 }),
  verifiedAt: timestamp('verified_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('kusp_bank_accounts_institution_idx').on(t.institution)]);

/**
 * Movimentações financeiras da tesouraria. Toda operação tem id único,
 * idempotência e trilha (ver kusp_audit_log). Valores em unidades-base da moeda
 * (centavos p/ BRL, micro-USD p/ USD), sempre inteiros.
 */
export const kuspTreasuryMovements = pgTable('kusp_treasury_movements', {
  id: uuid('id').primaryKey().defaultRandom(),
  accountId: uuid('account_id').notNull().references(() => kuspBankAccounts.id),
  direction: kuspMovementDirectionEnum('direction').notNull(),
  kind: kuspMovementKindEnum('kind').notNull(),
  /** Unidades-base da moeda (inteiro). */
  amountBase: numeric('amount_base', { precision: 30, scale: 0 }).notNull(),
  currency: varchar('currency', { length: 8 }).notNull(),
  /** Ativo (stablecoin) ao qual o recurso está vinculado; null = caixa geral. */
  assetId: uuid('asset_id').references(() => kuspAssets.id),
  reference: varchar('reference', { length: 160 }),
  counterparty: varchar('counterparty', { length: 160 }),
  status: kuspMovementStatusEnum('status').notNull().default('PENDING'),
  /** Comprovante (hash/URL/id do documento) — exigido para conciliar. */
  proofRef: text('proof_ref'),
  idempotencyKey: varchar('idempotency_key', { length: 80 }),
  createdBy: varchar('created_by', { length: 254 }).notNull(),
  confirmedBy: varchar('confirmed_by', { length: 254 }),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  occurredAt: timestamp('occurred_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('kusp_treasury_movements_idem_uq').on(t.idempotencyKey),
  index('kusp_treasury_movements_account_idx').on(t.accountId, t.createdAt),
  index('kusp_treasury_movements_asset_idx').on(t.assetId),
]);

// ---------------------------------------------------------------- Investment Manager
export const kuspInvestments = pgTable('kusp_investments', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Ativo cujas reservas financiam a aplicação; null = caixa geral. */
  assetId: uuid('asset_id').references(() => kuspAssets.id),
  accountId: uuid('account_id').references(() => kuspBankAccounts.id),
  institution: varchar('institution', { length: 120 }).notNull(),
  instrument: varchar('instrument', { length: 120 }).notNull(),
  /** Principal aplicado em unidades-base da moeda. */
  principalBase: numeric('principal_base', { precision: 30, scale: 0 }).notNull(),
  currency: varchar('currency', { length: 8 }).notNull(),
  /** Taxa anual em bps; o tipo diz se é contratada ou apenas estimada. */
  rateBps: integer('rate_bps').notNull().default(0),
  rateType: kuspRateTypeEnum('rate_type').notNull().default('ESTIMATED'),
  startDate: timestamp('start_date', { withTimezone: true }).notNull(),
  maturityDate: timestamp('maturity_date', { withTimezone: true }),
  liquidityClass: kuspLiquidityClassEnum('liquidity_class').notNull(),
  /** Dias para liquidar quando SCHEDULED. */
  liquidityDays: integer('liquidity_days'),
  riskGrade: varchar('risk_grade', { length: 10 }).notNull().default('N/A'),
  status: kuspInvestmentStatusEnum('status').notNull().default('ACTIVE'),
  /** Rendimento EFETIVAMENTE recebido (unidades-base) — nunca inclui estimativa. */
  receivedYieldBase: numeric('received_yield_base', { precision: 30, scale: 0 }).notNull().default('0'),
  /** Rendimento estimado/apropriado, ainda não recebido (separado por obrigação). */
  accruedYieldBase: numeric('accrued_yield_base', { precision: 30, scale: 0 }).notNull().default('0'),
  /** Custos/impostos pagos (unidades-base). */
  costsBase: numeric('costs_base', { precision: 30, scale: 0 }).notNull().default('0'),
  /** Quanto do principal já foi resgatado (unidades-base). */
  redeemedBase: numeric('redeemed_base', { precision: 30, scale: 0 }).notNull().default('0'),
  notes: text('notes'),
  createdBy: varchar('created_by', { length: 254 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('kusp_investments_asset_idx').on(t.assetId),
  index('kusp_investments_status_idx').on(t.status, t.maturityDate),
]);

export const kuspInvestmentEvents = pgTable('kusp_investment_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  investmentId: uuid('investment_id').notNull().references(() => kuspInvestments.id, { onDelete: 'cascade' }),
  kind: kuspInvestmentEventKindEnum('kind').notNull(),
  amountBase: numeric('amount_base', { precision: 30, scale: 0 }).notNull().default('0'),
  note: text('note'),
  proofRef: text('proof_ref'),
  actor: varchar('actor', { length: 254 }).notNull(),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('kusp_investment_events_inv_idx').on(t.investmentId)]);

// ---------------------------------------------------------------- Reserve Manager
/** Política de reservas por ativo (limites que disparam alertas e bloqueiam aplicações). */
export const kuspReservePolicies = pgTable('kusp_reserve_policies', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetId: uuid('asset_id').notNull().references(() => kuspAssets.id, { onDelete: 'cascade' }),
  /** Cobertura mínima exigida (10000 = 100%). */
  minCoverageBps: integer('min_coverage_bps').notNull().default(10000),
  /** Liquidez imediata mínima sobre as obrigações (ex.: 2000 = 20%). */
  minImmediateLiquidityBps: integer('min_immediate_liquidity_bps').notNull().default(2000),
  /** Abaixo deste nível de cobertura o alerta vira CRITICAL. */
  criticalCoverageBps: integer('critical_coverage_bps').notNull().default(9500),
  /** Classes de ativo elegíveis para cobertura (ex.: ["cash","investment_immediate"]). */
  eligibleClasses: jsonb('eligible_classes').$type<string[]>().notNull()
    .default(sql`'["cash","investment_immediate","investment_scheduled"]'::jsonb`),
  /** Exposição máxima por instituição (bps das reservas totais). */
  maxInstitutionExposureBps: integer('max_institution_exposure_bps').notNull().default(5000),
  updatedBy: varchar('updated_by', { length: 254 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('kusp_reserve_policies_asset_uq').on(t.assetId)]);

/**
 * Fotografia calculada da cobertura de um ativo. Append-only; o painel sempre lê
 * a mais recente e mostra `dataComplete=false` como "dados insuficientes", nunca
 * como ativo coberto.
 */
export const kuspReserveSnapshots = pgTable('kusp_reserve_snapshots', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetId: uuid('asset_id').notNull().references(() => kuspAssets.id, { onDelete: 'cascade' }),
  currency: varchar('currency', { length: 8 }).notNull(),
  /** Obrigações de resgate = circulante × preço de referência (unidades-base). */
  redemptionObligationsBase: numeric('redemption_obligations_base', { precision: 30, scale: 0 }).notNull(),
  /** Ativos elegíveis para cobertura segundo a política. */
  eligibleReservesBase: numeric('eligible_reserves_base', { precision: 30, scale: 0 }).notNull(),
  /** Caixa disponível de imediato. */
  immediateLiquidityBase: numeric('immediate_liquidity_base', { precision: 30, scale: 0 }).notNull(),
  /** Investimentos resgatáveis (imediato/prazo conhecido). */
  redeemableInvestmentsBase: numeric('redeemable_investments_base', { precision: 30, scale: 0 }).notNull(),
  /** Investimentos a vencer (não contam como liquidez imediata). */
  maturingInvestmentsBase: numeric('maturing_investments_base', { precision: 30, scale: 0 }).notNull(),
  /** Recursos em trânsito (movimentos PENDING). */
  inTransitBase: numeric('in_transit_base', { precision: 30, scale: 0 }).notNull(),
  /** Recursos já reservados para resgates aprovados. */
  committedToRedemptionsBase: numeric('committed_to_redemptions_base', { precision: 30, scale: 0 }).notNull(),
  /** Cobertura em bps (10000 = 100%); null quando obrigações = 0. */
  coverageBps: integer('coverage_bps'),
  /** Divergências de conciliação abertas no momento do cálculo. */
  openExceptions: integer('open_exceptions').notNull().default(0),
  /** false quando faltam dados (supply desatualizado, saldos não confirmados…). */
  dataComplete: boolean('data_complete').notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('kusp_reserve_snapshots_asset_idx').on(t.assetId, t.computedAt)]);

// ---------------------------------------------------------------- Redemption Manager
export const kuspRedemptions = pgTable('kusp_redemptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetId: uuid('asset_id').notNull().references(() => kuspAssets.id),
  /** Usuário da plataforma (quando autenticado). */
  userId: uuid('user_id').references(() => users.id),
  requesterName: varchar('requester_name', { length: 160 }).notNull(),
  /** Documento do solicitante (só dígitos). */
  requesterDocument: varchar('requester_document', { length: 32 }).notNull(),
  /** Quantidade de tokens (unidades-base do token). */
  tokenAmountBase: numeric('token_amount_base', { precision: 38, scale: 0 }).notNull(),
  /** Preço de referência travado na solicitação. */
  referencePrice: numeric('reference_price', { precision: 24, scale: 8 }).notNull(),
  /** Valor devido em unidades-base da moeda. */
  fiatAmountBase: numeric('fiat_amount_base', { precision: 30, scale: 0 }).notNull(),
  currency: varchar('currency', { length: 8 }).notNull(),
  /** Destino do pagamento (conta bancária/Pix do titular) — dados estruturados. */
  destination: jsonb('destination').$type<Record<string, unknown>>().notNull(),
  /** Carteira de origem dos tokens (devolução ao cofre, nunca burn). */
  sourceWallet: varchar('source_wallet', { length: 100 }),
  /** Tx on-chain da devolução dos tokens ao cofre, quando houver. */
  tokenReturnTx: varchar('token_return_tx', { length: 120 }),
  status: kuspRedemptionStatusEnum('status').notNull().default('REQUESTED'),
  /** Movimento de tesouraria que RESERVA os recursos (criado na aprovação). */
  reservedMovementId: uuid('reserved_movement_id').references(() => kuspTreasuryMovements.id),
  /** Movimento de tesouraria do PAGAMENTO executado. */
  payoutMovementId: uuid('payout_movement_id').references(() => kuspTreasuryMovements.id),
  paymentProofRef: text('payment_proof_ref'),
  rejectionReason: text('rejection_reason'),
  idempotencyKey: varchar('idempotency_key', { length: 80 }),
  requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
  approvedBy: varchar('approved_by', { length: 254 }),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  uniqueIndex('kusp_redemptions_idem_uq').on(t.idempotencyKey),
  index('kusp_redemptions_asset_status_idx').on(t.assetId, t.status),
  index('kusp_redemptions_user_idx').on(t.userId),
]);

/** Trilha append-only de mudanças de status do resgate. */
export const kuspRedemptionEvents = pgTable('kusp_redemption_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  redemptionId: uuid('redemption_id').notNull().references(() => kuspRedemptions.id, { onDelete: 'cascade' }),
  fromStatus: kuspRedemptionStatusEnum('from_status'),
  toStatus: kuspRedemptionStatusEnum('to_status').notNull(),
  actor: varchar('actor', { length: 254 }).notNull(),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('kusp_redemption_events_red_idx').on(t.redemptionId)]);

// ---------------------------------------------------------------- Proof of Reserves
export const kuspPorReports = pgTable('kusp_por_reports', {
  id: uuid('id').primaryKey().defaultRandom(),
  assetId: uuid('asset_id').notNull().references(() => kuspAssets.id, { onDelete: 'cascade' }),
  /** Snapshot de reservas que embasou o relatório. */
  reserveSnapshotId: uuid('reserve_snapshot_id').references(() => kuspReserveSnapshots.id),
  supplySnapshotId: uuid('supply_snapshot_id').references(() => kuspSupplySnapshots.id),
  circulatingSupply: numeric('circulating_supply', { precision: 38, scale: 0 }).notNull(),
  redemptionObligationsBase: numeric('redemption_obligations_base', { precision: 30, scale: 0 }).notNull(),
  eligibleReservesBase: numeric('eligible_reserves_base', { precision: 30, scale: 0 }).notNull(),
  immediateLiquidityBase: numeric('immediate_liquidity_base', { precision: 30, scale: 0 }).notNull(),
  investmentsBase: numeric('investments_base', { precision: 30, scale: 0 }).notNull(),
  inTransitBase: numeric('in_transit_base', { precision: 30, scale: 0 }).notNull(),
  currency: varchar('currency', { length: 8 }).notNull(),
  coverageBps: integer('coverage_bps'),
  /** DECLARED (autodeclarado) | ATTESTED (atestado por responsável) | AUDITED (auditoria independente). */
  verificationLevel: kuspVerificationLevelEnum('verification_level').notNull().default('DECLARED'),
  /** Quem atesta (nome/cargo) — obrigatório para ATTESTED/AUDITED. */
  attestor: varchar('attestor', { length: 160 }),
  /** Auditor independente (quando AUDITED). */
  auditor: varchar('auditor', { length: 160 }),
  /** Documentos comprobatórios (hashes/URLs). */
  documents: jsonb('documents').$type<Array<Record<string, unknown>>>().notNull().default(sql`'[]'::jsonb`),
  payloadHash: varchar('payload_hash', { length: 64 }),
  signature: varchar('signature', { length: 128 }),
  signerPubkey: varchar('signer_pubkey', { length: 64 }),
  published: boolean('published').notNull().default(false),
  reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().defaultNow(),
  createdBy: varchar('created_by', { length: 254 }).notNull(),
}, (t) => [index('kusp_por_reports_asset_idx').on(t.assetId, t.reportedAt)]);

// ---------------------------------------------------------------- RBAC
export const kuspUserRoles = pgTable('kusp_user_roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  role: kuspRoleEnum('role').notNull(),
  grantedBy: varchar('granted_by', { length: 254 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex('kusp_user_roles_uq').on(t.userId, t.role)]);

// ---------------------------------------------------------------- Aprovação múltipla (maker-checker)
/**
 * Operações sensíveis são criadas como propostas e só executam com N aprovações
 * de pessoas DIFERENTES do proponente (segregação de funções).
 */
export const kuspApprovals = pgTable('kusp_approvals', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: varchar('kind', { length: 60 }).notNull(),
  payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  requestedBy: varchar('requested_by', { length: 254 }).notNull(),
  requiredApprovals: integer('required_approvals').notNull().default(1),
  /** Lista de { approver, at } — o proponente nunca pode constar aqui. */
  approvals: jsonb('approvals').$type<Array<{ approver: string; at: string }>>().notNull().default(sql`'[]'::jsonb`),
  status: kuspApprovalStatusEnum('status').notNull().default('PENDING'),
  result: jsonb('result').$type<Record<string, unknown>>(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  executedAt: timestamp('executed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('kusp_approvals_status_idx').on(t.status, t.createdAt)]);

// ---------------------------------------------------------------- Audit Manager
/**
 * Log de auditoria append-only de TODOS os módulos KUSP. Não há rota de
 * UPDATE/DELETE; alterações silenciosas são detectáveis pelo hash encadeado.
 */
export const kuspAuditLog = pgTable('kusp_audit_log', {
  id: uuid('id').primaryKey().defaultRandom(),
  /** Ordem monotônica da cadeia (uuid não é ordenável; createdAt colide no mesmo ms). */
  seq: bigserial('seq', { mode: 'number' }).notNull(),
  /** E-mail do usuário ou nome do serviço. */
  actor: varchar('actor', { length: 254 }).notNull(),
  actorType: varchar('actor_type', { length: 20 }).notNull(), // user | service | system
  action: varchar('action', { length: 80 }).notNull(),
  entity: varchar('entity', { length: 60 }).notNull(),
  entityId: varchar('entity_id', { length: 80 }),
  before: jsonb('before').$type<Record<string, unknown>>(),
  after: jsonb('after').$type<Record<string, unknown>>(),
  /** api | webhook | system | job */
  source: varchar('source', { length: 20 }).notNull().default('api'),
  result: varchar('result', { length: 20 }).notNull().default('ok'),
  onchainTx: varchar('onchain_tx', { length: 120 }),
  requestId: varchar('request_id', { length: 80 }),
  /** sha256(linha anterior.chainHash + payload desta) — encadeia o log contra adulteração. */
  chainHash: varchar('chain_hash', { length: 64 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('kusp_audit_log_entity_idx').on(t.entity, t.entityId),
  index('kusp_audit_log_actor_idx').on(t.actor, t.createdAt),
]);

// ---------------------------------------------------------------- Alertas e conciliação
export const kuspAlerts = pgTable('kusp_alerts', {
  id: uuid('id').primaryKey().defaultRandom(),
  severity: kuspAlertSeverityEnum('severity').notNull(),
  kind: varchar('kind', { length: 60 }).notNull(),
  assetId: uuid('asset_id').references(() => kuspAssets.id),
  message: text('message').notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
  status: kuspAlertStatusEnum('status').notNull().default('OPEN'),
  /** Chave de deduplicação: um alerta OPEN por (kind, dedupeKey). */
  dedupeKey: varchar('dedupe_key', { length: 120 }),
  acknowledgedBy: varchar('acknowledged_by', { length: 254 }),
  resolvedBy: varchar('resolved_by', { length: 254 }),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index('kusp_alerts_status_idx').on(t.status, t.severity),
  uniqueIndex('kusp_alerts_dedupe_uq').on(t.kind, t.dedupeKey).where(sql`${t.status} = 'OPEN'`),
]);

/** Fila de exceções de conciliação para análise humana — nunca corrigida em silêncio. */
export const kuspReconciliationExceptions = pgTable('kusp_reconciliation_exceptions', {
  id: uuid('id').primaryKey().defaultRandom(),
  kind: varchar('kind', { length: 60 }).notNull(),
  assetId: uuid('asset_id').references(() => kuspAssets.id),
  description: text('description').notNull(),
  expected: jsonb('expected').$type<Record<string, unknown>>(),
  actual: jsonb('actual').$type<Record<string, unknown>>(),
  status: kuspExceptionStatusEnum('status').notNull().default('OPEN'),
  resolution: text('resolution'),
  resolvedBy: varchar('resolved_by', { length: 254 }),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (t) => [index('kusp_recon_exceptions_status_idx').on(t.status, t.createdAt)]);

// ---------------------------------------------------------------- Tipos
export type KuspAsset = typeof kuspAssets.$inferSelect;
export type NewKuspAsset = typeof kuspAssets.$inferInsert;
export type KuspIssuer = typeof kuspIssuers.$inferSelect;
export type KuspChain = typeof kuspChains.$inferSelect;
export type KuspAssetDeployment = typeof kuspAssetDeployments.$inferSelect;
export type KuspSupplySnapshot = typeof kuspSupplySnapshots.$inferSelect;
export type KuspPricePublication = typeof kuspPricePublications.$inferSelect;
export type KuspBankAccount = typeof kuspBankAccounts.$inferSelect;
export type KuspTreasuryMovement = typeof kuspTreasuryMovements.$inferSelect;
export type KuspInvestment = typeof kuspInvestments.$inferSelect;
export type KuspReservePolicy = typeof kuspReservePolicies.$inferSelect;
export type KuspReserveSnapshot = typeof kuspReserveSnapshots.$inferSelect;
export type KuspRedemption = typeof kuspRedemptions.$inferSelect;
export type KuspPorReport = typeof kuspPorReports.$inferSelect;
export type KuspAuditEntry = typeof kuspAuditLog.$inferSelect;
export type KuspAlert = typeof kuspAlerts.$inferSelect;
export type KuspReconciliationException = typeof kuspReconciliationExceptions.$inferSelect;
export type KuspApproval = typeof kuspApprovals.$inferSelect;
export type KuspRole = (typeof kuspRoleEnum.enumValues)[number];
export type KuspRedemptionStatus = (typeof kuspRedemptionStatusEnum.enumValues)[number];
