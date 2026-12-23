import { readFileSync } from 'node:fs';
import express, { type Express } from 'express';
import { LEGAL_DISCLAIMER, NATIVE_TOKENS } from './config/constants.js';
import { SANDBOX_PIX_KEY, type Env } from './config/env.js';
import type { DatabaseHandle } from './db/client.js';
import { errorHandler, notFoundHandler } from './middlewares/error-handler.js';
import { requestLogger } from './middlewares/request-logger.js';
import { corsPolicy, globalRateLimit, securityHeaders, verificationRateLimit, writeRateLimit } from './middlewares/security.js';
import { webhookAuth } from './middlewares/webhook-auth.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { AuthAuditService } from './modules/auth/auth-audit.service.js';
import { AuthThrottleService, LOGIN_MAX_ERRORS, type LockInfo } from './modules/auth/throttle.service.js';
import { SolanaDeliveryVerifier, type DeliveryVerifier } from './modules/p2p/custody/delivery-verifier.js';
import { MfaService } from './modules/auth/mfa.service.js';
import { parseMfaKey } from './modules/auth/totp.js';
import { createAdminGuard } from './middlewares/admin-guard.js';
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
import { SolanaCreationInspector, type CreationInspector } from './modules/registry/creation-inspector.js';
import { createIdentClientFromEnv, type IdentClient } from './modules/registry/ident-client.js';
import { networkFromCluster } from './modules/registry/kutr.js';
import { RegistryOutbox } from './modules/registry/outbox.service.js';
import { registrationRoutes } from './modules/registry/registration.routes.js';
import { CofreFeesService } from './modules/cofre-fees/cofre-fees.service.js';
import { cofreFeesRoutes } from './modules/cofre-fees/cofre-fees.routes.js';
import { p2pRoutes } from './modules/p2p/p2p.routes.js';
import { P2PService } from './modules/p2p/p2p.service.js';
import { PixKeyProvider, SimulatedPixProvider, type PaymentProvider } from './modules/p2p/payments/payment-provider.js';
import { SolanaRpcClient } from './modules/tokens/solana-rpc.js';
import { tokensRoutes } from './modules/tokens/tokens.routes.js';
import { TokensService } from './modules/tokens/tokens.service.js';
import { walletRoutes } from './modules/wallet/wallet.routes.js';
import { WalletService } from './modules/wallet/wallet.service.js';
import { buildKusp, type KuspModule } from './modules/kusp/index.js';
import { buildGlobalData, type GlobalDataDeps, type GlobalDataModule } from './modules/globaldata/index.js';
import type { Logger } from './shared/logger.js';

export interface AppDeps {
  env: Env;
  database: DatabaseHandle;
  logger: Logger;
  /** Injetáveis para trocar o Pix simulado/dispatcher simulado por integrações reais (ou mocks em teste). */
  paymentProvider?: PaymentProvider;
  dispatcher?: TokenDispatcher;
  deliveryVerifier?: DeliveryVerifier;
  emailSender?: EmailSender;
  phoneVerifier?: PhoneVerifier;
  /** Registro de tokens no Kiryat Ident: injetáveis para testes (cliente do Ident e leitor da blockchain). */
  identClient?: IdentClient | null;
  creationInspector?: CreationInspector;
  /** Kiryat Global Data API: fonte on-chain, envio de webhook e relógio trocáveis em teste. */
  globalData?: GlobalDataDeps;
}

export interface AppContainer {
  app: Express;
  services: { tokens: TokensService; wallet: WalletService; p2p: P2PService; b2b: B2BService; verification: VerificationService; auth: AuthService; kyc: KycService };
  /** Módulo KUSP (null quando KUSP_ENABLED=false). */
  kusp: KuspModule | null;
  globalData: GlobalDataModule | null;
  /** Fila do registro de tokens (null quando IDENT_ENABLED=false). */
  registryOutbox: RegistryOutbox | null;
}

/** Composição da aplicação (injeção de dependências manual, sem mágica). */
export function createApp(deps: AppDeps): AppContainer {
  const { env, database, logger } = deps;
  const db = database.db;

  // ---------------------------------------------------------------- Serviços
  const wallet = new WalletService(env.WALLET_NETWORKS);
  const tokens = new TokensService(db, new SolanaRpcClient(env.SOLANA_RPC_URL));
  // Pix por chave: com PIX_KEY real, cada ordem gera um BR Code de verdade (valor + txid) para a
  // chave configurada. Só a chave de sandbox (default de dev/test) mantém o provedor simulado.
  const pixCfg = { pixKey: env.PIX_KEY, merchantName: env.PIX_MERCHANT_NAME, merchantCity: env.PIX_MERCHANT_CITY };
  const payments =
    deps.paymentProvider ?? (env.PIX_KEY === SANDBOX_PIX_KEY ? new SimulatedPixProvider(pixCfg) : new PixKeyProvider(pixCfg));
  if (env.NODE_ENV === 'production' && payments instanceof SimulatedPixProvider) {
    logger.warn('PIX_KEY está com o valor de sandbox em produção: o Pix gerado NÃO recebe pagamentos reais');
  }
  const dispatcher = deps.dispatcher ?? buildDispatcher(env, logger);
  // Entrega manual conferida na rede (cluster e mints da custódia). Desligável por P2P_VERIFY_MANUAL_DELIVERY.
  const deliveryVerifier =
    deps.deliveryVerifier ??
    (env.P2P_VERIFY_MANUAL_DELIVERY ? new SolanaDeliveryVerifier(new SolanaRpcClient(env.SOLANA_DISPATCH_RPC_URL), custodyMints(env)) : null);
  const p2p = new P2PService(db, env, tokens, wallet, payments, dispatcher, logger, deliveryVerifier);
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
  const adminAccounts = [...new Set([...env.ADMIN_EMAILS, ...env.KUSP_SUPERADMIN_EMAILS, ...env.CONTRATO_EMAILS])];
  const auth = new AuthService(db, wallet, logger, { emails: adminAccounts, hours: env.ADMIN_SESSION_HOURS });
  // KYC: provedor automático via HTTP quando há KYC_API_URL+KEY; senão, revisão MANUAL (pending).
  const kycProvider: KycProvider =
    env.KYC_API_URL && env.KYC_API_KEY
      ? new HttpKycProvider({ apiUrl: env.KYC_API_URL, apiKey: env.KYC_API_KEY }, logger)
      : new ManualKycProvider(logger);
  const kyc = new KycService(db, kycProvider, logger);
  const cofreFees = new CofreFeesService(db);

  // Segurança de autenticação/admin: trava anti força bruta (persistida no banco),
  // auditoria de eventos e MFA TOTP. Chave inválida de MFA derruba o boot de propósito
  // (configuração errada não pode passar despercebida).
  const authAudit = new AuthAuditService(db, logger);
  const authThrottle = new AuthThrottleService(db, env.AUTH_THROTTLE_ENABLED);
  const mfaKey = env.MFA_TOTP_KEY ? parseMfaKey(env.MFA_TOTP_KEY) : null;
  if (!mfaKey) logger.warn('MFA_TOTP_KEY ausente: cadastro de MFA desabilitado (negar por padrão)');
  const mfa = new MfaService(db, auth, mfaKey, authAudit, authThrottle);
  const adminGuard = createAdminGuard(auth, mfa, authAudit, { adminEmails: env.ADMIN_EMAILS, mfaRequired: env.MFA_REQUIRED_FOR_ADMIN });

  // Dupla aprovação do Pix: 'auto' liga quando há 2+ administradores (com um só, travaria a operação).
  const fourEyes = env.P2P_FOUR_EYES === 'on' || (env.P2P_FOUR_EYES === 'auto' && new Set(env.ADMIN_EMAILS.map((e) => e.trim().toLowerCase()).filter(Boolean)).size >= 2);
  if (env.HARDENED && !fourEyes) logger.warn('Dupla aprovação do Pix desligada: um único administrador confirma pagamentos');

  // Aviso ao titular quando um bloqueio de login é aplicado (melhor esforço).
  const notifyLock = async (email: string, lock: LockInfo) => {
    const texto = `Detectamos ${LOGIN_MAX_ERRORS} tentativas seguidas de login com senha incorreta na sua conta. Por segurança, novas tentativas a partir daquela origem ficam bloqueadas por ${lock.hours} horas. Se foi você, aguarde ou redefina a senha em "Esqueci minha senha". Se não foi, sua senha continua válida — considere trocá-la e ativar a verificação em duas etapas.`;
    await emailSender.send(email, 'Tentativas de acesso bloqueadas na sua conta', `<p>${texto}</p>`, texto);
  };

  // ---------------------------------------------------------------- Middlewares globais
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', env.TRUST_PROXY ? 1 : false);
  app.use(requestLogger(logger));
  // Kiryat Global Data API: API pública com regras próprias de CORS, cabeçalhos, limites e formato de erro —
  // por isso entra ANTES dos middlewares de /api e responde tudo o que chega em /v1.
  const globalData = buildGlobalData(env, db, logger, vaultProgramId(env), deps.globalData);
  if (globalData) app.use('/v1', globalData.router);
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

  // País do visitante por IP (header injetado pela borda da Vercel; sobrescrito por ela,
  // não spoofável em produção). Uso: idioma e DDI padrão no frontend — nunca segurança.
  app.get('/api/geo', (req, res) => {
    const country = String(req.header('x-vercel-ip-country') || '').trim().toUpperCase();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ data: { country: /^[A-Z]{2}$/.test(country) ? country : null } });
  });

  app.get('/api', (_req, res) =>
    res.json({
      name: 'Casa da Moeda Master Digital API',
      version: '1.0.0',
      endpoints: [
        'GET    /api/geo',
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
        'GET    /api/p2p/admin/orders                       (Bearer admin)',
        'POST   /api/p2p/admin/orders/:id/confirm-payment   (Bearer admin)',
        'POST   /api/p2p/admin/orders/:id/deliver           (Bearer admin)',
        'POST   /api/p2p/admin/orders/:id/cancel            (Bearer admin)',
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
    // Qual provedor de Pix está ativo (PIX_CHAVE = chave real; SIMULATED_PIX = sandbox).
    res.json({ ...status, pixProvider: payments.name });
  });

  // KUSP (camada aditiva) é montado mais abaixo, mas o registry é construído aqui para
  // permitir o AUTO-REGISTRO de tokens da Cunhagem como ativos DRAFT no painel KUSP.
  const kusp = buildKusp(env, db, auth, logger);

  // Registro de tokens criados no Kiryat Ident. Independe do signer custodial: o fluxo de criação é não-custodial.
  // Montado ANTES das rotas do contrato e sem tocar nelas; desligado (padrão) responde `enabled: false`.
  const registryOutbox = buildRegistryOutbox(env, db, logger, deps);
  app.use('/api/factory', registrationRoutes({ auth, outbox: registryOutbox, network: registryNetwork(env), allowedEmails: env.CONTRATO_EMAILS, processGuard: guards.webhook }));

  if (factory) {
    app.use(
      '/api/factory',
      factoryRoutes(factory, { webhook: guards.webhook, write: guards.write }, { kuspRegistry: kusp?.services.registry ?? null, logger }),
    );
    logger.info({ programId: factory.programId.toBase58(), signer: factory.signerAddress }, 'mastter_factory: cliente on-chain ativo (/api/factory)');
  }

  app.use('/api/cofre-fees', cofreFeesRoutes(cofreFees, { webhook: guards.webhook, write: guards.write }));
  app.use('/api/tokens', tokensRoutes(tokens));
  app.use('/api/holders', holdersRoutes(new SolanaRpcClient(env.SOLANA_RPC_URL), { write: guards.write }));
  app.use('/api/wallet', walletRoutes(wallet));
  app.use(
    '/api/p2p',
    p2pRoutes(p2p, auth, guards, {
      kycRequired: env.KYC_REQUIRED_FOR_P2P,
      autoSettle: env.AUTO_SETTLE,
      admin: { adminGuard, audit: authAudit, fourEyes },
    }),
  );
  app.use('/api/b2b', b2bRoutes(b2b, guards));
  app.use('/api/verification', verificationRoutes(verification, guards));
  app.use('/api/kyc', kycRoutes(kyc, auth, guards, { adminGuard, audit: authAudit }));
  app.use('/api/access', accessRoutes(auth, env.CONTRATO_EMAILS, { adminEmails: env.ADMIN_EMAILS, scanUrl: env.KIRYAT_SCAN_URL, identityUrl: env.KIRYAT_IDENTITY_URL }));
  app.use('/api/auth', authRoutes(auth, verification, guards, { throttle: authThrottle, audit: authAudit, mfa, registerEmailCodeRequired: env.REGISTER_EMAIL_CODE_REQUIRED, notifyLock }));

  // ---------------------------------------------------------------- KUSP (Kiryat Universal Stablecoin Protocol)
  // Camada ADITIVA: registry, oráculo de referência, reservas, tesouraria,
  // investimentos, resgates, multichain, PoR, auditoria e RBAC. (Construído acima.)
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

  return { app, services: { tokens, wallet, p2p, b2b, verification, auth, kyc }, kusp, registryOutbox, globalData };
}

/** Rede canônica do registro para o cluster que este backend opera (testnet não tem rede no registro → devnet). */
function registryNetwork(env: Env) {
  return env.FACTORY_CLUSTER === 'mainnet' ? networkFromCluster('mainnet') : networkFromCluster('devnet');
}

/** Programa do cofre: o configurado, ou o `address` do IDL (mesma regra do cliente do contrato). */
function vaultProgramId(env: Env): string {
  if (env.FACTORY_PROGRAM_ID) return env.FACTORY_PROGRAM_ID;
  return JSON.parse(readFileSync(new URL('./modules/factory/idl/verum_protocol.json', import.meta.url), 'utf8')).address as string;
}

/** Fila do registro de tokens. null quando a integração está desligada (padrão). */
function buildRegistryOutbox(env: Env, db: DatabaseHandle['db'], logger: Logger, deps: AppDeps): RegistryOutbox | null {
  let client: IdentClient | null;
  try {
    client = deps.identClient !== undefined ? deps.identClient : createIdentClientFromEnv(env);
  } catch (e) {
    // Chave do cliente ilegível: a integração fica desligada, mas o site NÃO pode cair por causa dela (ERR-023).
    logger.error({ err: e instanceof Error ? e.message : String(e) }, 'Registro de tokens: IDENT_CLIENT_PRIVATE_KEY inválida; integração com o Kiryat Ident DESATIVADA até corrigir a variável');
    return null;
  }
  if (!client) return null;
  if (env.FACTORY_CLUSTER === 'testnet') {
    logger.warn('Registro de tokens: FACTORY_CLUSTER=testnet não tem rede no registro; integração com o Kiryat Ident desativada');
    return null;
  }
  const inspector = deps.creationInspector ?? new SolanaCreationInspector({ network: registryNetwork(env), rpcUrl: env.FACTORY_RPC_URL, programId: vaultProgramId(env) });
  logger.info({ network: registryNetwork(env), keyId: client.keyId }, 'Registro de tokens: encaminhamento ao Kiryat Ident ativo');
  return new RegistryOutbox(db, client, logger, { inspector });
}

/** No cluster da custódia só valem os mints informados por env; em mainnet, mescla com os nativos conhecidos. */
function custodyMints(env: Env): Record<string, string> {
  const baseMints = env.SOLANA_DISPATCH_CLUSTER === 'mainnet' ? Object.fromEntries(NATIVE_TOKENS.map((t) => [t.symbol, t.mint])) : {};
  return { ...baseMints, ...env.SOLANA_TOKEN_MINTS };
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

  const mints = custodyMints(env);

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
      programId: env.FACTORY_PROGRAM_ID,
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
