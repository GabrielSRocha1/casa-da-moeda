import express, { type Express } from 'express';
import { LEGAL_DISCLAIMER, NATIVE_TOKENS } from './config/constants.js';
import type { Env } from './config/env.js';
import type { DatabaseHandle } from './db/client.js';
import { errorHandler, notFoundHandler } from './middlewares/error-handler.js';
import { requestLogger } from './middlewares/request-logger.js';
import { corsPolicy, globalRateLimit, securityHeaders, verificationRateLimit, writeRateLimit } from './middlewares/security.js';
import { webhookAuth } from './middlewares/webhook-auth.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { b2bRoutes } from './modules/b2b/b2b.routes.js';
import { B2BService } from './modules/b2b/b2b.service.js';
import { ConsoleEmailSender, NodemailerEmailSender, type EmailSender } from './modules/verification/email-sender.js';
import { ConsolePhoneVerifier, TwilioPhoneVerifier, type PhoneVerifier } from './modules/verification/phone-verifier.js';
import { verificationRoutes } from './modules/verification/verification.routes.js';
import { VerificationService } from './modules/verification/verification.service.js';
import { KycService } from './modules/kyc/kyc.service.js';
import { kycRoutes } from './modules/kyc/kyc.routes.js';
import { ManualKycProvider, HttpKycProvider, type KycProvider } from './modules/kyc/kyc-provider.js';
import { accessRoutes } from './modules/access/access.routes.js';
import { holdersRoutes } from './modules/holders/holders.routes.js';
import { SimulatedTokenDispatcher, type TokenDispatcher } from './modules/p2p/custody/token-dispatcher.js';
import { SolanaTokenDispatcher } from './modules/p2p/custody/solana-dispatcher.js';
import { FactoryClient } from './modules/factory/factory-client.js';
import { factoryRoutes } from './modules/factory/factory.routes.js';
import { BankReserveClient } from './modules/bank-reserve/bank-reserve-client.js';
import { BankReserveService } from './modules/bank-reserve/bank-reserve.service.js';
import { bankReserveRoutes } from './modules/bank-reserve/bank-reserve.routes.js';
import { OracleSet } from './modules/bank-reserve/oracle.js';
import { TokenConfigService } from './modules/token-config/token-config.service.js';
import { tokenConfigRoutes } from './modules/token-config/token-config.routes.js';
import { CofreFeesService } from './modules/cofre-fees/cofre-fees.service.js';
import { cofreFeesRoutes } from './modules/cofre-fees/cofre-fees.routes.js';
import { p2pRoutes } from './modules/p2p/p2p.routes.js';
import { P2PService } from './modules/p2p/p2p.service.js';
import { SimulatedPixProvider, type PaymentProvider } from './modules/p2p/payments/payment-provider.js';
import { SolanaRpcClient } from './modules/tokens/solana-rpc.js';
import { tokensRoutes } from './modules/tokens/tokens.routes.js';
import { TokensService } from './modules/tokens/tokens.service.js';
import { walletRoutes } from './modules/wallet/wallet.routes.js';
import { WalletService } from './modules/wallet/wallet.service.js';
import { buildKusp, type KuspModule } from './modules/kusp/index.js';
import type { Logger } from './shared/logger.js';

export interface AppDeps {
  env: Env;
  database: DatabaseHandle;
  logger: Logger;
  /** Injetáveis para trocar o Pix simulado/dispatcher simulado por integrações reais (ou mocks em teste). */
  paymentProvider?: PaymentProvider;
  dispatcher?: TokenDispatcher;
  emailSender?: EmailSender;
  phoneVerifier?: PhoneVerifier;
}

export interface AppContainer {
  app: Express;
  services: { tokens: TokensService; wallet: WalletService; p2p: P2PService; b2b: B2BService; verification: VerificationService; auth: AuthService; kyc: KycService };
  /** Módulo KUSP (null quando KUSP_ENABLED=false). */
  kusp: KuspModule | null;
}

/** Composição da aplicação (injeção de dependências manual, sem mágica). */
export function createApp(deps: AppDeps): AppContainer {
  const { env, database, logger } = deps;
  const db = database.db;

  // ---------------------------------------------------------------- Serviços
  const wallet = new WalletService(env.WALLET_NETWORKS);
  const tokens = new TokensService(db, new SolanaRpcClient(env.SOLANA_RPC_URL));
  const payments =
    deps.paymentProvider ??
    new SimulatedPixProvider({ pixKey: env.PIX_KEY, merchantName: env.PIX_MERCHANT_NAME, merchantCity: env.PIX_MERCHANT_CITY });
  const dispatcher = deps.dispatcher ?? buildDispatcher(env, logger);
  const p2p = new P2PService(db, env, tokens, wallet, payments, dispatcher, logger);
  const b2b = new B2BService(db, wallet, logger);
  const factory = buildFactoryClient(env, logger);

  // Confirmação de e-mail/telefone: providers reais quando há credenciais; console em dev/test.
  const emailSender =
    deps.emailSender ??
    (env.SMTP_USER && env.SMTP_PASS
      ? new NodemailerEmailSender({
          host: env.SMTP_HOST,
          port: env.SMTP_PORT,
          secure: env.SMTP_SECURE,
          user: env.SMTP_USER,
          pass: env.SMTP_PASS,
          from: env.MAIL_FROM,
        })
      : new ConsoleEmailSender(logger));
  const phoneVerifier =
    deps.phoneVerifier ??
    (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_VERIFY_SERVICE_SID
      ? new TwilioPhoneVerifier({
          accountSid: env.TWILIO_ACCOUNT_SID,
          authToken: env.TWILIO_AUTH_TOKEN,
          verifyServiceSid: env.TWILIO_VERIFY_SERVICE_SID,
        })
      : new ConsolePhoneVerifier(logger, env.VERIFY_CODE_TTL_MINUTES));
  const verification = new VerificationService(db, env, emailSender, phoneVerifier, logger);
  const auth = new AuthService(db, wallet, logger);
  // KYC: provedor automático via HTTP quando há KYC_API_URL+KEY; senão, revisão MANUAL (pending).
  const kycProvider: KycProvider =
    env.KYC_API_URL && env.KYC_API_KEY
      ? new HttpKycProvider({ apiUrl: env.KYC_API_URL, apiKey: env.KYC_API_KEY }, logger)
      : new ManualKycProvider(logger);
  const kyc = new KycService(db, kycProvider, logger);
  const tokenConfig = new TokenConfigService(db);
  const cofreFees = new CofreFeesService(db);

  // ---------------------------------------------------------------- Middlewares globais
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY ? 1 : false);
  app.use(requestLogger(logger));
  app.use(securityHeaders());
  app.use(corsPolicy(env));
  // KYC recebe a foto do documento (data URL) — limite próprio, antes do JSON global de 20 kB.
  app.use('/api/kyc', express.json({ limit: '8mb' }));
  app.use(express.json({ limit: '20kb' }));
  app.use(globalRateLimit(env));

  const guards = { write: writeRateLimit(env), webhook: webhookAuth(env.WEBHOOK_SECRET), verify: verificationRateLimit(env) };

  // ---------------------------------------------------------------- Rotas
  app.get('/health', async (_req, res) => {
    try {
      await database.ping();
      res.json({ status: 'ok', database: database.driver, uptime: Math.round(process.uptime()) });
    } catch {
      res.status(503).json({ status: 'degraded', database: 'unreachable' });
    }
  });

  app.get('/api', (_req, res) =>
    res.json({
      name: 'Casa da Moeda Master Digital API',
      version: '1.0.0',
      endpoints: [
        'POST   /api/token-configs',
        'GET    /api/token-configs/:id',
        'PATCH  /api/token-configs/:id',
        'GET    /api/cofre-fees/:mint',
        'POST   /api/cofre-fees                (x-webhook-secret)',
        'GET    /api/tokens',
        'GET    /api/tokens/:symbol',
        'GET    /api/tokens/:symbol/activity',
        'GET    /api/holders/:mintOrSymbol',
        'POST   /api/wallet/validate',
        'POST   /api/p2p/orders',
        'GET    /api/p2p/orders/:id',
        'POST   /api/p2p/orders/:id/cancel',
        'PATCH  /api/p2p/orders/:id/status   (x-webhook-secret)',
        'GET    /api/b2b/tokens/categories',
        'POST   /api/b2b/tokens/create',
        'GET    /api/b2b/tokens/requests/:id',
        'POST   /api/b2b/partnerships',
        'POST   /api/auth/register',
        'POST   /api/auth/login',
        'POST   /api/auth/reset-password',
        'GET    /api/auth/me          (Bearer)',
        'POST   /api/auth/logout      (Bearer)',
        'POST   /api/verification/email/send',
        'POST   /api/verification/email/confirm',
        'POST   /api/verification/phone/send',
        'POST   /api/verification/phone/confirm',
        'POST   /api/kyc/submit        (Bearer)',
        'GET    /api/kyc/status        (Bearer)',
        'GET    /api/kyc/admin/pending            (Bearer admin)',
        'GET    /api/kyc/admin/:userId/document   (Bearer admin)',
        'POST   /api/kyc/admin/:userId/review     (Bearer admin)',
      ],
      disclaimer: LEGAL_DISCLAIMER,
    }),
  );

  // Status da custódia on-chain (qual dispatcher está ativo, cluster, tesouraria e mints).
  app.get('/api/custody', (_req, res) => {
    const status =
      dispatcher instanceof SolanaTokenDispatcher
        ? { mode: 'onchain', ...dispatcher.status() }
        : { mode: 'simulated', dispatcher: dispatcher.name };
    res.json(status);
  });

  if (factory) {
    app.use('/api/factory', factoryRoutes(factory, { webhook: guards.webhook, write: guards.write }));
    logger.info({ programId: factory.programId.toBase58(), signer: factory.signerAddress }, 'mastter_factory: cliente on-chain ativo (/api/factory)');
  }

  const bank = buildBankReserve(env, logger);
  if (bank) {
    app.use('/api/bank-reserve', bankReserveRoutes(bank.service, bank.tokenDecimals, { write: guards.write }));
    logger.info({ programId: bank.programId, signer: bank.signer }, 'lastro bancário: ativo (/api/bank-reserve)');
  }

  app.use('/api/token-configs', tokenConfigRoutes(tokenConfig, { write: guards.write }));
  app.use('/api/cofre-fees', cofreFeesRoutes(cofreFees, { webhook: guards.webhook, write: guards.write }));
  app.use('/api/tokens', tokensRoutes(tokens));
  app.use('/api/holders', holdersRoutes(new SolanaRpcClient(env.SOLANA_RPC_URL), { write: guards.write }));
  app.use('/api/wallet', walletRoutes(wallet));
  app.use('/api/p2p', p2pRoutes(p2p, auth, guards, { kycRequired: env.KYC_REQUIRED_FOR_P2P }));
  app.use('/api/b2b', b2bRoutes(b2b, guards));
  app.use('/api/verification', verificationRoutes(verification, guards));
  app.use('/api/kyc', kycRoutes(kyc, auth, guards, env.ADMIN_EMAILS));
  app.use('/api/access', accessRoutes(auth, env.CONTRATO_EMAILS));
  app.use('/api/auth', authRoutes(auth, verification, guards));

  // ---------------------------------------------------------------- KUSP (Kiryat Universal Stablecoin Protocol)
  // Camada ADITIVA: registry, oráculo de referência, reservas, tesouraria,
  // investimentos, resgates, multichain, PoR, auditoria e RBAC.
  const kusp = buildKusp(env, db, auth, logger);
  if (kusp) {
    app.use('/api/kusp/public', kusp.publicRouter());
    app.use('/api/kusp', kusp.adminRouter({ write: guards.write }));
    // Seed idempotente (redes padrão) em segundo plano — nunca derruba o boot.
    void kusp.seed().catch((err) => logger.warn({ err }, 'KUSP: seed das redes padrão falhou (segue sem)'));
    logger.info('KUSP: rotas ativas (/api/kusp admin+RBAC, /api/kusp/public transparência)');
  }

  // ---------------------------------------------------------------- Erros
  app.use(notFoundHandler);
  app.use(errorHandler);

  return { app, services: { tokens, wallet, p2p, b2b, verification, auth, kyc }, kusp };
}

/**
 * Escolhe o dispatcher de custódia conforme o ambiente:
 * - 'solana' (ou 'auto' com keypair da tesouraria presente) → transferência SPL real on-chain;
 * - caso contrário → dispatcher simulado (comportamento anterior, usado em dev/test).
 * Qualquer falha ao montar o dispatcher real cai no simulado, com aviso — nunca derruba o boot.
 */
function buildDispatcher(env: Env, logger: Logger): TokenDispatcher {
  const simulated = new SimulatedTokenDispatcher();
  const hasTreasury = Boolean(env.SOLANA_TREASURY_KEYPAIR_PATH || env.SOLANA_TREASURY_SECRET_KEY);
  const wantSolana = env.DISPATCHER_MODE === 'solana' || (env.DISPATCHER_MODE === 'auto' && hasTreasury);

  if (!wantSolana) {
    logger.info({ dispatcher: simulated.name, mode: env.DISPATCHER_MODE }, 'Custódia on-chain: dispatcher simulado');
    return simulated;
  }

  // No cluster do dispatcher só valem os mints informados por env; em mainnet, mescla com os nativos conhecidos.
  const baseMints =
    env.SOLANA_DISPATCH_CLUSTER === 'mainnet'
      ? Object.fromEntries(NATIVE_TOKENS.map((t) => [t.symbol, t.mint]))
      : {};
  const mints = { ...baseMints, ...env.SOLANA_TOKEN_MINTS };

  try {
    const solana = new SolanaTokenDispatcher({
      rpcUrl: env.SOLANA_DISPATCH_RPC_URL,
      cluster: env.SOLANA_DISPATCH_CLUSTER,
      treasuryKeypairPath: env.SOLANA_TREASURY_KEYPAIR_PATH,
      treasurySecretKey: env.SOLANA_TREASURY_SECRET_KEY,
      mints,
      fallback: simulated,
      logger,
    });
    logger.info(solana.status(), 'Custódia on-chain: dispatcher REAL ativo');
    return solana;
  } catch (err) {
    logger.error({ err }, 'Falha ao montar o dispatcher real; usando o simulado');
    return simulated;
  }
}

/**
 * Monta o módulo de lastro bancário se houver pool-alvo, admin e operadores do
 * oráculo configurados. Retorna null caso contrário (rotas /api/bank-reserve não montadas).
 */
function buildBankReserve(
  env: Env,
  logger: Logger,
): { service: BankReserveService; tokenDecimals: number; programId: string; signer: string } | null {
  const tokenMint = env.BANK_DEMO_TOKEN_MINT;
  const reserveMint = env.BANK_DEMO_RESERVE_MINT;
  const adminKeypairPath = env.BANK_ADMIN_KEYPAIR_PATH ?? env.SOLANA_TREASURY_KEYPAIR_PATH;
  const adminSecretKey = env.BANK_ADMIN_SECRET_KEY ?? env.SOLANA_TREASURY_SECRET_KEY;
  const operators = env.BANK_ORACLE_KEYS;

  if (!tokenMint || !reserveMint) {
    logger.info('lastro bancário: pool-alvo não definido (BANK_DEMO_TOKEN_MINT/RESERVE_MINT) — rotas desativadas');
    return null;
  }
  if ((!adminKeypairPath && !adminSecretKey) || operators.length === 0) {
    logger.info('lastro bancário: admin ou operadores do oráculo ausentes — rotas desativadas');
    return null;
  }

  try {
    const oracle = new OracleSet({ operators, threshold: env.BANK_ORACLE_THRESHOLD || operators.length });
    const client = new BankReserveClient({
      rpcUrl: env.BANK_RESERVE_RPC_URL,
      cluster: 'localnet',
      clusterId: env.BANK_RESERVE_CLUSTER_ID,
      adminKeypairPath,
      adminSecretKey,
      oracle,
      logger,
    });
    const service = new BankReserveService(
      client,
      {
        tokenMint,
        reserveMint,
        demoAccount: {
          institution: 'ACME-INVEST',
          agency: '0001',
          account: '000123456',
          currency: 'USD',
          salt: env.BANK_FINGERPRINT_SALT,
        },
        credentialsVersion: env.BANK_CREDENTIALS_VERSION,
        reserveDecimals: env.BANK_DEMO_RESERVE_DECIMALS,
      },
      logger,
    );
    return { service, tokenDecimals: env.BANK_DEMO_TOKEN_DECIMALS, programId: client.programId.toBase58(), signer: client.signerAddress };
  } catch (err) {
    logger.error({ err }, 'Falha ao montar o módulo de lastro bancário; rotas desativadas');
    return null;
  }
}

/**
 * Monta o cliente Anchor do mastter_factory se houver keypair de comprador (a tesouraria, por padrão).
 * Retorna null quando não configurado — nesse caso as rotas /api/factory não são montadas.
 */
function buildFactoryClient(env: Env, logger: Logger): FactoryClient | null {
  const buyerKeypairPath = env.FACTORY_BUYER_KEYPAIR_PATH ?? env.SOLANA_TREASURY_KEYPAIR_PATH;
  const buyerSecretKey = env.FACTORY_BUYER_SECRET_KEY ?? env.SOLANA_TREASURY_SECRET_KEY;
  if (!buyerKeypairPath && !buyerSecretKey) return null;

  try {
    return new FactoryClient({
      rpcUrl: env.FACTORY_RPC_URL,
      cluster: env.FACTORY_CLUSTER,
      buyerKeypairPath,
      buyerSecretKey,
      quoteMint: env.FACTORY_QUOTE_MINT,
      casaRecipient: env.FACTORY_CASA_RECIPIENT,
      logger,
    });
  } catch (err) {
    logger.error({ err }, 'Falha ao montar o cliente do mastter_factory; rotas /api/factory desativadas');
    return null;
  }
}
