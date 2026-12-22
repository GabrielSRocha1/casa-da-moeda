import 'dotenv/config';
import { z } from 'zod';

/**
 * Leitura e validação das variáveis de ambiente.
 * Falha cedo (no boot) se algo estiver inválido, com mensagem clara.
 */

const bool = (def: boolean) =>
  z
    .union([z.boolean(), z.string()])
    .optional()
    .transform((v) => (v === undefined ? def : typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase())));

const csv = (def: string) =>
  z
    .string()
    .optional()
    .transform((v) => (v ?? def).split(',').map((s) => s.trim()).filter(Boolean));

const DEV_WEBHOOK_SECRET = 'dev-webhook-secret-change-me';
/** Chave Pix de sandbox (default de dev/test): com ela o Pix gerado é SIMULADO. */
export const SANDBOX_PIX_KEY = 'pix-sandbox@casadamoeda.dev';

const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /** Definida pela própria Vercel em cada deploy: production | preview | development. */
    VERCEL_ENV: z.string().optional(),
    PORT: z.coerce.number().int().min(1).max(65535).default(3333),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    DATABASE_URL: z.string().min(1).default('pglite://./data/pglite'),
    DATABASE_SSL: bool(false),

    /**
     * Origens aceitas pelo CORS (lista separada por vírgula). Em produção o "*" NÃO abre a API:
     * vira a lista de PUBLIC_ORIGINS (o próprio site). Fora de produção, "*" libera tudo.
     */
    CORS_ORIGINS: csv('*'),
    /** Endereços do próprio site, usados como CORS padrão em produção. */
    PUBLIC_ORIGINS: csv('https://www.kiryatbit.com,https://kiryatbit.com'),
    WEBHOOK_SECRET: z.string().optional(),
    RATE_LIMIT_ENABLED: bool(true),
    // Na Vercel toda requisição chega via proxy: sem trust proxy, req.ip é o IP interno
    // e o rate limit vira um bucket global compartilhado por todos os usuários.
    // Por isso o valor é forçado para true lá, mesmo se o painel disser false.
    TRUST_PROXY: bool(false).transform((v) => v || Boolean(process.env.VERCEL)),

    P2P_FEE_BPS: z.coerce.number().int().min(0).max(5000).default(690),
    /** Spread sobre o câmbio USD→BRL (bps) embutido no preço em reais dos tokens nativos. */
    FX_SPREAD_BPS: z.coerce.number().int().min(0).max(2000).default(190),
    P2P_MIN_FIAT: z.coerce.number().positive().default(20),
    P2P_MAX_FIAT: z.coerce.number().positive().default(50_000),
    ORDER_TTL_MINUTES: z.coerce.number().int().min(1).max(1440).default(40),
    AUTO_SETTLE: bool(false),

    WALLET_NETWORKS: csv('solana,evm').pipe(z.array(z.enum(['solana', 'evm'])).min(1)),

    /** Chave Pix que RECEBE os pagamentos. Com o valor de sandbox (default) o Pix é simulado. */
    PIX_KEY: z.string().min(1).max(77).default(SANDBOX_PIX_KEY),
    PIX_MERCHANT_NAME: z.string().min(1).default('CASA DA MOEDA MASTER'),
    PIX_MERCHANT_CITY: z.string().min(1).default('SAO PAULO'),

    PRICE_FEED_INTERVAL_MS: z.coerce.number().int().min(0).default(15_000),

    /** 'live' = preços/movimentação reais (Solana + APIs públicas); 'simulated' = passeio aleatório local. */
    PRICE_FEED_MODE: z.enum(['live', 'simulated']).default('live'),
    /** RPC pública da Solana usada para movimentação on-chain e dados de supply (preços = mainnet). */
    SOLANA_RPC_URL: z.string().url().default('https://api.mainnet-beta.solana.com'),

    // ---------------------------------------------------------------- Custódia on-chain (dispatcher real)
    // Ponte backend → Solana para ENVIAR tokens na liquidação de ordens P2P.
    // RPC própria (separada da do feed de preços, que lê mainnet) para apontar à devnet sem quebrar os preços.
    /** 'auto' = usa o dispatcher real se houver keypair da tesouraria; senão simula. 'simulated'/'solana' forçam o modo. */
    DISPATCHER_MODE: z.enum(['auto', 'simulated', 'solana']).default('auto'),
    /** RPC usada pelo dispatcher real (devnet por padrão). Independente de SOLANA_RPC_URL. */
    SOLANA_DISPATCH_RPC_URL: z.string().url().default('https://api.devnet.solana.com'),
    /** Rótulo do cluster do dispatcher (apenas para logs e links do explorer). */
    SOLANA_DISPATCH_CLUSTER: z.enum(['mainnet', 'devnet', 'testnet']).default('devnet'),
    /** Caminho do arquivo de keypair da tesouraria (formato array JSON do solana-keygen). Nunca commitar. */
    SOLANA_TREASURY_KEYPAIR_PATH: z.string().optional(),
    /** Alternativa ao arquivo: secret key da tesouraria em base58 (hot wallet). Preferir o arquivo. */
    SOLANA_TREASURY_SECRET_KEY: z.string().optional(),
    // ---------------------------------------------------------------- Programa on-chain mastter_factory
    /** RPC usada pelo cliente Anchor do mastter_factory (devnet por padrão). */
    FACTORY_RPC_URL: z.string().url().default('https://api.devnet.solana.com'),
    /** Rótulo do cluster do factory (links do explorer / status). */
    FACTORY_CLUSTER: z.enum(['mainnet', 'devnet', 'testnet']).default('devnet'),
    /** Override do program ID. Vazio = usa o do IDL (devnet 2E4Dw…). Mainnet = DDR4rGVyqjJ9…(ver MAINNET). */
    FACTORY_PROGRAM_ID: z.string().optional(),
    /** Keypair do comprador/pagador que assina as instruções do factory. Default: a tesouraria. */
    FACTORY_BUYER_KEYPAIR_PATH: z.string().optional(),
    FACTORY_BUYER_SECRET_KEY: z.string().optional(),
    /** Mint da moeda de cotação (USDC) usada ao criar novos pools (initialize_pool). */
    FACTORY_QUOTE_MINT: z.string().optional(),
    /** Carteira imutável da Casa da Moeda que recebe o 1,5% (compra e venda). Default: o signer. */
    FACTORY_CASA_RECIPIENT: z.string().optional(),
    /** Mapa símbolo→mint no cluster do dispatcher, ex.: "BDC:...,VRC:...,ESCT:...". Sobrepõe os mints de mainnet. */
    SOLANA_TOKEN_MINTS: z
      .string()
      .optional()
      .transform((v) =>
        (v ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
          .reduce<Record<string, string>>((acc, pair) => {
            const [sym, mint] = pair.split(':').map((x) => x.trim());
            if (sym && mint) acc[sym.toUpperCase()] = mint;
            return acc;
          }, {}),
      ),

    // E-mail transacional (Zoho SMTP). Sem SMTP_USER/SMTP_PASS em dev, os códigos vão para o log.
    SMTP_HOST: z.string().default('smtp.zoho.com'),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(465),
    /** true = SSL direto (porta 465); false = STARTTLS (porta 587). */
    SMTP_SECURE: bool(true),
    SMTP_USER: z.string().optional(),
    SMTP_PASS: z.string().optional(),
    MAIL_FROM: z.string().default('Casa da Moeda Master Digital <no-reply@kiryatbit.com>'),

    // Twilio Verify (confirmação de telefone por SMS). Sem credenciais em dev, os códigos vão para o log.
    TWILIO_ACCOUNT_SID: z.string().optional(),
    TWILIO_AUTH_TOKEN: z.string().optional(),
    TWILIO_VERIFY_SERVICE_SID: z.string().optional(),

    // Regras dos códigos de verificação
    VERIFY_CODE_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
    VERIFY_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
    VERIFY_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().min(0).max(3600).default(60),
    /**
     * Exige o código de 6 dígitos enviado ao e-mail (emailCode) para CRIAR a conta —
     * garante que o e-mail é real antes do cadastro. Desligar apenas em teste.
     */
    REGISTER_EMAIL_CODE_REQUIRED: bool(true),

    // KYC (verificação de identidade). Sem KYC_API_URL/KEY, usa o verificador de sandbox.
    // KYC_REQUIRED_FOR_P2P=true exige KYC aprovado para criar ordem Pix (ligar em produção).
    KYC_API_URL: z.string().url().optional(),
    KYC_API_KEY: z.string().optional(),
    KYC_REQUIRED_FOR_P2P: bool(false),
    // E-mails com acesso de administrador (revisão de KYC). Ex.: ADMIN_EMAILS=voce@dominio.com,outro@dominio.com
    ADMIN_EMAILS: csv(''),

    // ---------------------------------------------------------------- Segurança de autenticação (admin)
    /**
     * Chave de 32 bytes (base64 ou hex) para criptografar segredos TOTP no banco (AES-256-GCM).
     * Sem a chave, o CADASTRO de MFA é negado (negar por padrão); verificação de quem já tem segue.
     * Gerar com: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
     */
    MFA_TOTP_KEY: z.string().optional(),
    /**
     * Exige MFA verificado na sessão para rotas administrativas. Default: true em produção
     * (admin sem autenticador só consegue cadastrar o MFA), false em dev/test.
     */
    MFA_REQUIRED_FOR_ADMIN: z.union([z.boolean(), z.string()]).optional(),
    /** Validade (horas) da sessão de contas administrativas — prazo absoluto. */
    ADMIN_SESSION_HOURS: z.coerce.number().int().min(1).max(720).default(12),
    /**
     * Dupla aprovação na confirmação de pagamento Pix: on | off | auto (ativa quando há 2+
     * e-mails em ADMIN_EMAILS). Quem pede a confirmação não pode aprová-la.
     */
    P2P_FOUR_EYES: z.enum(['on', 'off', 'auto']).default('auto'),
    /**
     * Confere na rede a transação informada na entrega manual (confirmada, mint e valor
     * certos, carteira de quem comprou). Default: true em produção, false em dev/test.
     */
    P2P_VERIFY_MANUAL_DELIVERY: z.union([z.boolean(), z.string()]).optional(),
    /** Trava progressiva de login persistida no banco (anti força bruta entre instâncias). */
    AUTH_THROTTLE_ENABLED: bool(true),
    // E-mails autorizados a ver a página do contrato (contrato.html). Ex.: CONTRATO_EMAILS=voce@dominio.com
    CONTRATO_EMAILS: csv(''),
    /**
     * Endereços (https) das ferramentas Kiryat hospedadas à parte. Só são entregues a administradores
     * (GET /api/access/ferramentas) para a home mostrar os links. Vazio = o link não aparece para ninguém.
     */
    KIRYAT_SCAN_URL: z.string().optional().default(''),
    KIRYAT_IDENTITY_URL: z.string().optional().default(''),

    // ---------------------------------------------------------------- Kiryat Universal Token Registry (integração com o Ident)
    /** Liga o envio de eventos do registro de tokens ao Kiryat Ident. Desligado por padrão: nada é enviado. */
    IDENT_ENABLED: bool(false),
    /** URL base do Kiryat Ident (igual ao KIRYAT_PUBLIC_URL dele). https obrigatório em produção. */
    IDENT_API_URL: z.string().url().optional(),
    /** Identificador deste sistema como cliente de serviço no Ident (ex.: kiryat-bit). */
    IDENT_CLIENT_ID: z.string().min(3).max(40).optional(),
    /** Chave privada Ed25519 (PEM; "\\n" literais são aceitos) usada para assinar a assertiva OAuth. Só no servidor. */
    IDENT_CLIENT_PRIVATE_KEY: z.string().optional(),

    // ---------------------------------------------------------------- Kiryat Global Data API (/v1)
    /** Liga a API pública de dados (/v1). Desligada por padrão: nenhuma rota é criada. */
    GLOBAL_DATA_ENABLED: bool(false),
    /** Mints acompanhados (precisam ter cofre no verum_protocol da rede de FACTORY_CLUSTER). */
    GLOBAL_DATA_MINTS: csv(''),
    /** Logos: "mint=https://…,mint=https://…". */
    GLOBAL_DATA_LOGOS: z.string().optional().transform((v) => Object.fromEntries((v ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((s) => { const i = s.indexOf('='); return [s.slice(0, i), s.slice(i + 1)]; }).filter(([k, u]) => k && /^https:\/\//.test(u ?? ''))) as Record<string, string>),
    /** Dólares de TESTE aceitos como reserva além dos oficiais: "mint:USDC,mint:USDT". Recusado em mainnet. */
    GLOBAL_DATA_USD_MINTS: z.string().optional().transform((v) => Object.fromEntries((v ?? '').split(',').map((s) => s.trim().split(':')).filter((p) => p[0] && (p[1] === 'USDC' || p[1] === 'USDT'))) as Record<string, 'USDC' | 'USDT'>),
    /** Idade máxima da leitura on-chain; passou disso o status vira STALE. */
    GLOBAL_DATA_MAX_AGE_SECONDS: z.coerce.number().int().min(10).max(3600).default(120),
    /** Intervalo mínimo entre releituras da rede para o mesmo token. */
    GLOBAL_DATA_REFRESH_SECONDS: z.coerce.number().int().min(1).max(600).default(15),
    /** RPC usado pela API (padrão: FACTORY_RPC_URL). Nunca aparece em resposta. */
    GLOBAL_DATA_RPC_URL: z.string().url().optional(),
    /** Chave AES-256 (32 bytes, base64 ou hex) que cifra os segredos dos webhooks. Sem ela os webhooks ficam desligados. */
    GLOBAL_DATA_SECRET_KEY: z.string().optional(),
    /** Exige TLS (308 nas leituras, recusa com chave). Padrão: ligado em produção. Atrás de proxy exige TRUST_PROXY=true. */
    GLOBAL_DATA_REQUIRE_TLS: z.string().optional().transform((v) => (v === undefined || v === '' ? undefined : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase()))),
    /** Requisições por minuto, por IP, sem chave. */
    GLOBAL_DATA_ANON_LIMIT_PER_MINUTE: z.coerce.number().int().min(1).max(100000).default(120),
    /** URL pública da API (sem /v1), usada na documentação e no OpenAPI. */
    GLOBAL_DATA_PUBLIC_URL: z.string().url().optional(),

    /** Programa kiryat_price desta rede. Com ele, /v1/tokens/{mint}/feed lê a PDA on-chain. Ausente = rota responde 404. */
    KIRYAT_PRICE_PROGRAM_ID: z.string().regex(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/).optional(),
    /** Chave base58 de uma carteira que SÓ paga a taxa das transações `update` (não é autoridade de nada). Sem ela, a API só lê o feed. */
    KIRYAT_PRICE_UPDATER_SECRET_KEY: z.string().optional(),

    // ---------------------------------------------------------------- KUSP (Kiryat Universal Stablecoin Protocol)
    /** Liga/desliga as rotas /api/kusp (módulos aditivos; não afeta nada existente). */
    KUSP_ENABLED: bool(true),
    /**
     * Seed Ed25519 (hex de 64 chars ou base58) usada para ASSINAR publicações de preço
     * e relatórios de prova de reservas. Sem a chave, os dados são publicados como
     * NÃO assinados (nível "declarado") — nunca se inventa assinatura.
     */
    KUSP_ORACLE_SECRET_KEY: z.string().optional(),
    /** Superadmins do KUSP (bootstrap do RBAC). Vazio = usa ADMIN_EMAILS. */
    KUSP_SUPERADMIN_EMAILS: csv(''),
    /** Staleness: idade máxima (minutos) de um preço publicado antes de ser marcado STALE. */
    KUSP_PRICE_MAX_AGE_MINUTES: z.coerce.number().int().min(1).default(1440),
    /** Valor (em unidades-base da moeda) a partir do qual movimentos de tesouraria exigem segunda aprovação. */
    KUSP_APPROVAL_THRESHOLD_BASE: z.coerce.number().int().min(0).default(1_000_000_00),
    /** Limites de resgate por solicitação e por usuário/dia (unidades-base da moeda; 0 = sem limite). */
    KUSP_REDEMPTION_MAX_PER_REQUEST_BASE: z.coerce.number().int().min(0).default(0),
    KUSP_REDEMPTION_MAX_PER_USER_DAY_BASE: z.coerce.number().int().min(0).default(0),
  })
  .transform((env, ctx) => {
    if (env.GLOBAL_DATA_ENABLED) {
      const issue = (path: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: [path], message });
      if (env.GLOBAL_DATA_MINTS.some((m) => !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m))) issue('GLOBAL_DATA_MINTS', 'contém endereço inválido');
      if (env.FACTORY_CLUSTER === 'mainnet' && Object.keys(env.GLOBAL_DATA_USD_MINTS).length) issue('GLOBAL_DATA_USD_MINTS', 'dólar de teste não é aceito em mainnet');
      if (env.GLOBAL_DATA_SECRET_KEY && ![Buffer.from(env.GLOBAL_DATA_SECRET_KEY, 'base64').length, /^[0-9a-fA-F]{64}$/.test(env.GLOBAL_DATA_SECRET_KEY) ? 32 : 0].includes(32)) issue('GLOBAL_DATA_SECRET_KEY', 'deve ter 32 bytes (base64 ou hex)');
      const gdProd = env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
      if (gdProd && env.GLOBAL_DATA_REQUIRE_TLS === false) issue('GLOBAL_DATA_REQUIRE_TLS', 'não pode ser desligado em produção');
      if (process.env.VERCEL && (env.GLOBAL_DATA_REQUIRE_TLS ?? gdProd) && !env.TRUST_PROXY) issue('TRUST_PROXY', 'precisa ser true atrás de proxy quando a Global Data API exige TLS (senão toda leitura vira redirecionamento)');
    }
    if (env.IDENT_ENABLED) {
      for (const k of ['IDENT_API_URL', 'IDENT_CLIENT_ID', 'IDENT_CLIENT_PRIVATE_KEY'] as const) {
        if (!env[k]) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [k], message: 'obrigatório quando IDENT_ENABLED=true' });
      }
      const identProd = env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
      if (identProd && env.IDENT_API_URL && !env.IDENT_API_URL.startsWith('https://')) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['IDENT_API_URL'], message: 'https obrigatório em produção' });
      }
    }
    // Em produção o segredo do webhook é obrigatório e não pode ser o valor de exemplo.
    let secret = env.WEBHOOK_SECRET;
    if (!secret) {
      if (env.NODE_ENV === 'production') {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['WEBHOOK_SECRET'], message: 'obrigatório em produção' });
        return z.NEVER;
      }
      secret = DEV_WEBHOOK_SECRET;
    }
    if (secret.length < 16) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['WEBHOOK_SECRET'], message: 'mínimo de 16 caracteres' });
      return z.NEVER;
    }
    if (env.NODE_ENV === 'production' && secret === DEV_WEBHOOK_SECRET) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['WEBHOOK_SECRET'], message: 'troque o valor de exemplo em produção' });
      return z.NEVER;
    }
    if (env.P2P_MIN_FIAT >= env.P2P_MAX_FIAT) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['P2P_MIN_FIAT'], message: 'deve ser menor que P2P_MAX_FIAT' });
      return z.NEVER;
    }
    // Em produção o envio real de e-mail e SMS é obrigatório (em dev cai no provider de console).
    if (env.NODE_ENV === 'production') {
      for (const key of ['SMTP_USER', 'SMTP_PASS', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_VERIFY_SERVICE_SID'] as const) {
        if (!env[key]) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key], message: 'obrigatório em produção' });
        }
      }
      if (!env.SMTP_USER || !env.SMTP_PASS || !env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || !env.TWILIO_VERIFY_SERVICE_SID) {
        return z.NEVER;
      }
    }
    const flag = (v: boolean | string | undefined, def: boolean) =>
      v === undefined ? def : typeof v === 'boolean' ? v : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
    // Os padrões de segurança valem no deploy de produção da Vercel MESMO que NODE_ENV esteja
    // gravado com outro valor no painel (já aconteceu: a API ficou com CORS aberto por isso).
    const prod = env.NODE_ENV === 'production' || env.VERCEL_ENV === 'production';
    return {
      ...env,
      WEBHOOK_SECRET: secret,
      /** true = ambiente de produção para efeito dos padrões de segurança. */
      HARDENED: prod,
      MFA_REQUIRED_FOR_ADMIN: flag(env.MFA_REQUIRED_FOR_ADMIN, prod),
      P2P_VERIFY_MANUAL_DELIVERY: flag(env.P2P_VERIFY_MANUAL_DELIVERY, prod),
    };
  });

export type Env = z.output<typeof EnvSchema>;

/** Carrega o ambiente; `overrides` é usado pelos testes. */
export function loadEnv(overrides: Record<string, unknown> = {}): Env {
  const parsed = EnvSchema.safeParse({ ...process.env, ...overrides });
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Variáveis de ambiente inválidas:\n${issues}`);
  }
  return parsed.data;
}
