import { randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { allowedOrigins } from '../src/middlewares/security.js';
import { originNetwork } from '../src/modules/auth/throttle.service.js';
import { SolanaDeliveryVerifier, type DeliveryVerifier } from '../src/modules/p2p/custody/delivery-verifier.js';
import type { EmailSender } from '../src/modules/verification/email-sender.js';
import { buildTestApp, solanaAddress, validCpf } from './helpers.js';
import { safeToolUrl } from '../src/modules/access/access.routes.js';

/**
 * Blindagem (docs/08-SEGURANCA.md): bloqueio progressivo 2 h / 9 h / 24 h, sessão
 * administrativa curta, CORS, dupla aprovação do Pix e conferência on-chain da entrega manual.
 */

const HOUR = 60 * 60_000;
const PASSWORD = 'frase-senha-Longa-e-unica-42';

class FakeEmailSender implements EmailSender {
  sent: Array<{ to: string; subject: string; text: string }> = [];
  async send(to: string, subject: string, _h: string, text: string): Promise<void> {
    this.sent.push({ to, subject, text });
  }
  lastCode(): string {
    return [...this.sent].reverse().find((m) => /\b\d{6}\b/.test(m.text))?.text.match(/\b(\d{6})\b/)?.[1] ?? '';
  }
}

function registerBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Pessoa Teste',
    email: `s${randomBytes(6).toString('hex')}@exemplo.com`,
    phoneDdi: '55',
    phoneNumber: '11987654321',
    wallet: solanaAddress(),
    password: PASSWORD,
    cpfCnpj: validCpf(),
    ...overrides,
  };
}

describe('rede de origem do bloqueio', () => {
  it('agrupa IPv4 em /24 e IPv6 em /64', () => {
    expect(originNetwork('203.0.113.7')).toBe(originNetwork('203.0.113.250'));
    expect(originNetwork('203.0.113.7')).not.toBe(originNetwork('203.0.114.7'));
    expect(originNetwork('::ffff:203.0.113.7')).toBe(originNetwork('203.0.113.9'));
    expect(originNetwork('2001:db8:1:2:aaaa::1')).toBe(originNetwork('2001:db8:1:2:bbbb::9'));
    expect(originNetwork('2001:db8:1:2::1')).not.toBe(originNetwork('2001:db8:1:3::1'));
  });
});

describe('bloqueio progressivo de login (3 erros → 2 h, 9 h, 24 h)', () => {
  type Ctx = Awaited<ReturnType<typeof buildTestApp>>;
  let ctx: Ctx;
  const emailSender = new FakeEmailSender();

  beforeAll(async () => {
    ctx = await buildTestApp({ TRUST_PROXY: 'true', VERIFY_RESEND_COOLDOWN_SECONDS: '0' }, { emailSender });
  });
  afterAll(async () => {
    await ctx.close();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const login = (email: string, password: string, ip = '203.0.113.7') =>
    request(ctx.app).post('/api/auth/login').set('X-Forwarded-For', ip).send({ email, password });
  const erra3 = async (email: string, ip?: string) => {
    for (let i = 0; i < 3; i++) expect((await login(email, 'senha-errada-999', ip)).status).toBe(401);
  };
  const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it('3 erros bloqueiam 2 h; novo ciclo 9 h; depois 24 h — mesmo com a senha certa', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const body = registerBody();
    await request(ctx.app).post('/api/auth/register').send(body).expect(201);

    // 2 erros não bloqueiam.
    expect((await login(body.email, 'senha-errada-999')).status).toBe(401);
    expect((await login(body.email, 'senha-errada-999')).status).toBe(401);
    // 3º erro fecha o ciclo: a senha CERTA passa a ser recusada.
    expect((await login(body.email, 'senha-errada-999')).status).toBe(401);
    const locked = await login(body.email, PASSWORD);
    expect(locked.status).toBe(429);
    expect(locked.body.error.code).toBe('TOO_MANY_ATTEMPTS');
    expect(locked.body.error.details.retryAfterSeconds).toBeGreaterThan(2 * 3600 - 60);
    expect(locked.body.error.details.retryAfterSeconds).toBeLessThanOrEqual(2 * 3600);

    // Faltando 1 minuto para as 2 h ainda está bloqueado; tentar durante o bloqueio não prorroga.
    advance(2 * HOUR - 60_000);
    expect((await login(body.email, PASSWORD)).status).toBe(429);
    advance(2 * 60_000);

    // Segundo ciclo: 9 h.
    await erra3(body.email);
    const l2 = await login(body.email, PASSWORD);
    expect(l2.status).toBe(429);
    expect(l2.body.error.details.retryAfterSeconds).toBeGreaterThan(9 * 3600 - 60);
    advance(9 * HOUR + 60_000);

    // Terceiro ciclo: 24 h (teto) — e o quarto continua em 24 h.
    await erra3(body.email);
    expect((await login(body.email, PASSWORD)).body.error.details.retryAfterSeconds).toBeGreaterThan(24 * 3600 - 60);
    advance(24 * HOUR + 60_000);
    await erra3(body.email);
    const l4 = await login(body.email, PASSWORD);
    expect(l4.body.error.details.retryAfterSeconds).toBeGreaterThan(24 * 3600 - 60);
    expect(l4.body.error.details.retryAfterSeconds).toBeLessThanOrEqual(24 * 3600);
  });

  it('não se contorna trocando de IP na mesma rede; o titular entra de outra rede', async () => {
    const body = registerBody();
    await request(ctx.app).post('/api/auth/register').send(body).expect(201);
    await erra3(body.email, '198.51.100.10');

    // Outro IP da mesma rede (/24), sem cookie nenhum: continua bloqueado.
    expect((await login(body.email, PASSWORD, '198.51.100.99')).status).toBe(429);
    // O titular, de outra rede, entra normalmente (terceiros não trancam a conta dele).
    expect((await login(body.email, PASSWORD, '192.0.2.50')).status).toBe(200);
  });

  it('o bloqueio é auditado e o titular é avisado por e-mail', async () => {
    const body = registerBody();
    await request(ctx.app).post('/api/auth/register').send(body).expect(201);
    emailSender.sent.length = 0;
    await erra3(body.email, '198.51.100.20');
    const aviso = emailSender.sent.find((m) => m.to === body.email);
    expect(aviso?.subject).toMatch(/bloqueadas/i);
    expect(aviso?.text).toContain('2 horas');
    expect(aviso?.text).not.toContain(PASSWORD);

    // Conta que não existe: mesmo comportamento por fora, sem e-mail.
    emailSender.sent.length = 0;
    await erra3('ninguem-aqui@exemplo.com', '198.51.100.21');
    expect(emailSender.sent).toHaveLength(0);
  });

  it('acerto antes do 3º erro zera o contador; redefinir a senha libera a conta', async () => {
    const body = registerBody();
    await request(ctx.app).post('/api/auth/register').send(body).expect(201);
    const ip = '198.51.100.30';

    expect((await login(body.email, 'senha-errada-999', ip)).status).toBe(401);
    expect((await login(body.email, 'senha-errada-999', ip)).status).toBe(401);
    expect((await login(body.email, PASSWORD, ip)).status).toBe(200);
    // Contador zerado: mais 2 erros não bloqueiam.
    expect((await login(body.email, 'senha-errada-999', ip)).status).toBe(401);
    expect((await login(body.email, 'senha-errada-999', ip)).status).toBe(401);
    expect((await login(body.email, PASSWORD, ip)).status).toBe(200);

    await erra3(body.email, ip);
    expect((await login(body.email, PASSWORD, ip)).status).toBe(429);
    await request(ctx.app).post('/api/verification/email/send').set('X-Forwarded-For', ip).send({ email: body.email });
    const nova = 'outra-frase-Longa-e-unica-77';
    await request(ctx.app)
      .post('/api/auth/reset-password')
      .set('X-Forwarded-For', ip)
      .send({ email: body.email, code: emailSender.lastCode(), password: nova })
      .expect(200);
    expect((await login(body.email, nova, ip)).status).toBe(200);
  });

  it('ataque distribuído: 10 erros de redes diferentes travam a conta por pouco tempo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const body = registerBody();
    await request(ctx.app).post('/api/auth/register').send(body).expect(201);
    for (let i = 0; i < 10; i++) expect((await login(body.email, 'senha-errada-999', `10.${i}.0.1`)).status).toBe(401);
    // Rede nova, senha certa: a trava global da conta segura…
    const g = await login(body.email, PASSWORD, '172.16.5.5');
    expect(g.status).toBe(429);
    expect(g.body.error.details.retryAfterSeconds).toBeLessThanOrEqual(15 * 60);
    // …mas só por 15 minutos: não dá para trancar a conta de alguém por horas.
    advance(16 * 60_000);
    expect((await login(body.email, PASSWORD, '172.16.5.5')).status).toBe(200);
  });
});

describe('sessão administrativa e CORS', () => {
  it('conta administrativa recebe sessão de 12 h; conta comum, de 30 dias', async () => {
    const adminEmail = 'chefe-sessao@exemplo.com';
    const ctx = await buildTestApp({ ADMIN_EMAILS: adminEmail });
    try {
      const admin = await request(ctx.app).post('/api/auth/register').send(registerBody({ email: adminEmail }));
      const comum = await request(ctx.app).post('/api/auth/register').send(registerBody());
      const left = (iso: string) => new Date(iso).getTime() - Date.now();
      expect(left(admin.body.data.expiresAt)).toBeLessThanOrEqual(12 * HOUR);
      expect(left(admin.body.data.expiresAt)).toBeGreaterThan(11 * HOUR);
      expect(left(comum.body.data.expiresAt)).toBeGreaterThan(29 * 24 * HOUR);
    } finally {
      await ctx.close();
    }
  });

  it('em produção "*" vira a lista do próprio site; fora dela continua aberto', () => {
    const base = { CORS_ORIGINS: ['*'], PUBLIC_ORIGINS: ['https://www.kiryatbit.com', 'https://kiryatbit.com'] };
    expect(allowedOrigins({ ...base, HARDENED: true })).toEqual(base.PUBLIC_ORIGINS);
    expect(allowedOrigins({ ...base, HARDENED: false })).toBeNull();
    expect(allowedOrigins({ ...base, CORS_ORIGINS: ['https://painel.exemplo.com'], HARDENED: true })).toEqual(['https://painel.exemplo.com']);
  });

  it('deploy de produção da Vercel é tratado como produção mesmo com NODE_ENV diferente', async () => {
    // Regressão: NODE_ENV gravado com outro valor no painel deixava CORS aberto e padrões desligados.
    // undefined = sem valor explícito, para valer o padrão do ambiente.
    const ctx = await buildTestApp({ NODE_ENV: 'development', VERCEL_ENV: 'production', MFA_REQUIRED_FOR_ADMIN: undefined, P2P_VERIFY_MANUAL_DELIVERY: undefined });
    try {
      expect(ctx.env.HARDENED).toBe(true);
      expect(ctx.env.MFA_REQUIRED_FOR_ADMIN).toBe(true);
      expect(ctx.env.P2P_VERIFY_MANUAL_DELIVERY).toBe(true);
      const evil = await request(ctx.app).get('/api/tokens').set('Origin', 'https://evil.example');
      expect(evil.headers['access-control-allow-origin']).toBeUndefined();
      const site = await request(ctx.app).get('/api/tokens').set('Origin', 'https://www.kiryatbit.com');
      expect(site.headers['access-control-allow-origin']).toBe('https://www.kiryatbit.com');
    } finally {
      await ctx.close();
    }
    const preview = await buildTestApp({ NODE_ENV: 'development', VERCEL_ENV: 'preview' });
    try {
      expect(preview.env.HARDENED).toBe(false);
    } finally {
      await preview.close();
    }
  });

  it('origem fora da lista não recebe Access-Control-Allow-Origin', async () => {
    const ctx = await buildTestApp({ CORS_ORIGINS: 'https://www.kiryatbit.com' });
    try {
      const ok = await request(ctx.app).get('/api/tokens').set('Origin', 'https://www.kiryatbit.com');
      expect(ok.headers['access-control-allow-origin']).toBe('https://www.kiryatbit.com');
      const evil = await request(ctx.app).get('/api/tokens').set('Origin', 'https://evil.example');
      expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await ctx.close();
    }
  });
});

describe('dupla aprovação na confirmação de pagamento Pix', () => {
  const A = 'operador-a@exemplo.com';
  const B = 'operador-b@exemplo.com';
  type Ctx = Awaited<ReturnType<typeof buildTestApp>>;
  let ctx: Ctx;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    // Dois administradores → modo 'auto' liga a dupla aprovação.
    ctx = await buildTestApp({ ADMIN_EMAILS: `${A},${B}` });
    tokenA = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: A }))).body.data.token;
    tokenB = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: B }))).body.data.token;
  });
  afterAll(async () => {
    await ctx.close();
  });

  const as = (token: string, m: 'get' | 'post', path: string) => request(ctx.app)[m](path).set('Authorization', `Bearer ${token}`);
  const newOrder = async () =>
    (await request(ctx.app).post('/api/p2p/orders').send({ assetSymbol: 'bdc', fiatAmount: 100, userWalletAddress: solanaAddress() })).body.data.id as string;
  const statusOf = async (id: string) => (await request(ctx.app).get(`/api/p2p/orders/${id}`)).body.data.status;

  it('quem pede não aprova sozinho; outro administrador aprova e só então a ordem vira PAGA', async () => {
    const id = await newOrder();

    const pedido = await as(tokenA, 'post', `/api/p2p/admin/orders/${id}/confirm-payment`).send({ paymentReference: 'E2E-777' });
    expect(pedido.status).toBe(202);
    expect(pedido.body.meta.pendingApproval).toBe(true);
    expect(await statusOf(id)).toBe('PENDING');

    // O mesmo administrador insistindo não muda nada.
    expect((await as(tokenA, 'post', `/api/p2p/admin/orders/${id}/confirm-payment`).send({})).status).toBe(202);
    expect(await statusOf(id)).toBe('PENDING');

    // A fila mostra quem pediu.
    const fila = await as(tokenB, 'get', '/api/p2p/admin/orders');
    expect(fila.body.meta.fourEyes).toBe(true);
    expect(fila.body.meta.pendingConfirmations[id]).toBe(A);

    const aprovado = await as(tokenB, 'post', `/api/p2p/admin/orders/${id}/confirm-payment`).send({});
    expect(aprovado.status).toBe(200);
    expect(aprovado.body.data.status).toBe('PAID');
    expect(aprovado.body.data.payment.reference).toBe('E2E-777');
  });

  it('com P2P_FOUR_EYES=off um administrador confirma sozinho', async () => {
    const solo = await buildTestApp({ ADMIN_EMAILS: `${A},${B}`, P2P_FOUR_EYES: 'off' });
    try {
      const token = (await request(solo.app).post('/api/auth/register').send(registerBody({ email: A }))).body.data.token;
      const id = (await request(solo.app).post('/api/p2p/orders').send({ assetSymbol: 'bdc', fiatAmount: 100, userWalletAddress: solanaAddress() })).body.data.id;
      const r = await request(solo.app).post(`/api/p2p/admin/orders/${id}/confirm-payment`).set('Authorization', `Bearer ${token}`).send({});
      expect(r.status).toBe(200);
      expect(r.body.data.status).toBe('PAID');
    } finally {
      await solo.close();
    }
  });
});

describe('entrega manual conferida na rede', () => {
  const MINT = 'AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9';
  const signature = () => bs58.encode(randomBytes(64));
  const bal = (owner: string, amount: string, mint = MINT) => ({ accountIndex: 1, mint, owner, uiTokenAmount: { amount, decimals: 6 } });
  const rpcWith = (tx: unknown) => ({ getTransaction: async () => tx as never });
  const check = (to: string) => ({ txHash: signature(), assetSymbol: 'BDC', tokenAmount: '10.50000000', toAddress: to, network: 'solana' });

  it('aceita a transação que entregou a quantidade certa na carteira certa', async () => {
    const to = solanaAddress();
    const v = new SolanaDeliveryVerifier(rpcWith({ slot: 1, blockTime: 1, meta: { err: null, preTokenBalances: [bal(to, '1000000')], postTokenBalances: [bal(to, '11500000')] } }), { BDC: MINT });
    await expect(v.verify(check(to))).resolves.toBeUndefined();
  });

  it('recusa: não confirmada, com erro, outra carteira, valor menor ou outro token', async () => {
    const to = solanaAddress();
    const outra = solanaAddress();
    const code = async (tx: unknown) => {
      try {
        await new SolanaDeliveryVerifier(rpcWith(tx), { BDC: MINT }).verify(check(to));
        return 'ok';
      } catch (e) {
        return (e as { code: string }).code;
      }
    };
    expect(await code(null)).toBe('TX_NOT_CONFIRMED');
    expect(await code({ slot: 1, blockTime: 1, meta: { err: { x: 1 }, postTokenBalances: [bal(to, '10500000')] } })).toBe('TX_FAILED');
    expect(await code({ slot: 1, blockTime: 1, meta: { err: null, postTokenBalances: [bal(outra, '10500000')] } })).toBe('TRANSFER_MISMATCH');
    expect(await code({ slot: 1, blockTime: 1, meta: { err: null, postTokenBalances: [bal(to, '10499999')] } })).toBe('TRANSFER_MISMATCH');
    expect(await code({ slot: 1, blockTime: 1, meta: { err: null, postTokenBalances: [bal(to, '10500000', 'So11111111111111111111111111111111111111112')] } })).toBe('TRANSFER_MISMATCH');
  });

  it('RPC fora do ar não dá baixa; sem mint configurado a entrega não é aceita', async () => {
    const to = solanaAddress();
    const fora = new SolanaDeliveryVerifier({ getTransaction: async () => { throw new Error('timeout'); } }, { BDC: MINT });
    await expect(fora.verify(check(to))).rejects.toMatchObject({ code: 'CHAIN_UNAVAILABLE' });
    await expect(new SolanaDeliveryVerifier(rpcWith(null), {}).verify(check(to))).rejects.toMatchObject({ code: 'DELIVERY_NOT_VERIFIABLE' });
  });

  it('na API: transação que não confere mantém a ordem PAGA', async () => {
    const admin = 'entrega-admin@exemplo.com';
    const recusa: DeliveryVerifier = {
      verify: async () => {
        const { conflict } = await import('../src/shared/errors.js');
        throw conflict('TRANSFER_MISMATCH', 'não confere');
      },
    };
    const ctx = await buildTestApp({ ADMIN_EMAILS: admin }, { deliveryVerifier: recusa });
    try {
      const token = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: admin }))).body.data.token;
      const id = (await request(ctx.app).post('/api/p2p/orders').send({ assetSymbol: 'bdc', fiatAmount: 100, userWalletAddress: solanaAddress() })).body.data.id;
      await request(ctx.app).post(`/api/p2p/admin/orders/${id}/confirm-payment`).set('Authorization', `Bearer ${token}`).send({}).expect(200);
      const r = await request(ctx.app).post(`/api/p2p/admin/orders/${id}/deliver`).set('Authorization', `Bearer ${token}`).send({ txHash: signature() });
      expect(r.status).toBe(409);
      expect(r.body.error.code).toBe('TRANSFER_MISMATCH');
      expect((await request(ctx.app).get(`/api/p2p/orders/${id}`)).body.data.status).toBe('PAID');
    } finally {
      await ctx.close();
    }
  });
});

describe('MFA obrigatório no painel KUSP', () => {
  it('quem tem papel no KUSP não passa com sessão sem segundo fator', async () => {
    const admin = 'kusp-mfa@exemplo.com';
    const ctx = await buildTestApp({ ADMIN_EMAILS: admin, MFA_REQUIRED_FOR_ADMIN: 'true', MFA_TOTP_KEY: randomBytes(32).toString('base64') });
    try {
      const token = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: admin }))).body.data.token;
      const r = await request(ctx.app).get('/api/kusp/assets').set('Authorization', `Bearer ${token}`);
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('MFA_REQUIRED');
    } finally {
      await ctx.close();
    }
    // Com a exigência desligada (dev/test), a mesma conta entra.
    const livre = await buildTestApp({ ADMIN_EMAILS: admin });
    try {
      const token = (await request(livre.app).post('/api/auth/register').send(registerBody({ email: admin }))).body.data.token;
      expect((await request(livre.app).get('/api/kusp/assets').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    } finally {
      await livre.close();
    }
  });
});

describe('links das ferramentas Kiryat (Scan / Identity) na home', () => {
  it('só administrador recebe os endereços; sem login 401, conta comum 403', async () => {
    const adminEmail = 'chefe-ferramentas@exemplo.com';
    const ctx = await buildTestApp({ ADMIN_EMAILS: adminEmail, KIRYAT_SCAN_URL: 'https://scan.exemplo.com', KIRYAT_IDENTITY_URL: 'javascript:alert(1)' });
    try {
      const admin = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: adminEmail }))).body.data.token;
      const comum = (await request(ctx.app).post('/api/auth/register').send(registerBody())).body.data.token;
      expect((await request(ctx.app).get('/api/access/ferramentas')).status).toBe(401);
      const negado = await request(ctx.app).get('/api/access/ferramentas').set('Authorization', `Bearer ${comum}`);
      expect(negado.status).toBe(403);
      expect(negado.body.error.code).toBe('ADMIN_FORBIDDEN');
      expect(JSON.stringify(negado.body)).not.toContain('scan.exemplo.com');
      const ok = await request(ctx.app).get('/api/access/ferramentas').set('Authorization', `Bearer ${admin}`);
      expect(ok.status).toBe(200);
      // endereço que não é http(s) nunca é entregue (o link correspondente fica escondido)
      expect(ok.body.data).toEqual({ allowed: true, tools: { scan: 'https://scan.exemplo.com/', identity: null } });
    } finally {
      await ctx.close();
    }
  });

  it('sem endereço configurado o administrador recebe null (nenhum link inventado)', async () => {
    const adminEmail = 'chefe-sem-url@exemplo.com';
    const ctx = await buildTestApp({ ADMIN_EMAILS: adminEmail });
    try {
      const admin = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: adminEmail }))).body.data.token;
      const ok = await request(ctx.app).get('/api/access/ferramentas').set('Authorization', `Bearer ${admin}`);
      expect(ok.body.data.tools).toEqual({ scan: null, identity: null });
    } finally {
      await ctx.close();
    }
  });

  it('safeToolUrl aceita só URL absoluta http(s)', () => {
    expect(safeToolUrl('https://scan.kiryatbit.com')).toBe('https://scan.kiryatbit.com/');
    expect(safeToolUrl(' http://127.0.0.1:8080 ')).toBe('http://127.0.0.1:8080/');
    for (const bad of [undefined, '', '   ', '/scan', 'scan.kiryatbit.com', 'javascript:alert(1)', 'data:text/html,x']) expect(safeToolUrl(bad)).toBeNull();
  });
});
