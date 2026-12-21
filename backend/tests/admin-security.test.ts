import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totpCode } from '../src/modules/auth/totp.js';
import { buildTestApp, solanaAddress, validCpf } from './helpers.js';

/**
 * Validação dos controles administrativos (docs/security/admin-auth-review.md §6):
 * matriz 401/403 das rotas admin, trava anti força bruta, fluxo MFA completo,
 * política de senha, logout-all e MFA obrigatório para admin.
 */

const ADMIN_EMAIL = 'admin-sec@exemplo.com';
const MFA_KEY = randomBytes(32).toString('base64');
const GOOD_PASSWORD = 'frase-senha-Longa-e-unica-42';

function registerBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Usuária de Teste',
    email: `u${randomBytes(6).toString('hex')}@exemplo.com`,
    phoneDdi: '55',
    phoneNumber: '11987654321',
    wallet: solanaAddress(),
    password: GOOD_PASSWORD,
    cpfCnpj: validCpf(),
    ...overrides,
  };
}

describe('segurança administrativa', () => {
  let ctx: Awaited<ReturnType<typeof buildTestApp>>;

  beforeAll(async () => {
    ctx = await buildTestApp({ ADMIN_EMAILS: ADMIN_EMAIL, MFA_TOTP_KEY: MFA_KEY });
  });
  afterAll(async () => {
    await ctx.close();
  });

  // ------------------------------------------------- Autorização (negar por padrão)
  it('rota admin: 401 sem token, 403 para não-admin, 200 para admin', async () => {
    await request(ctx.app).get('/api/kyc/admin/pending').expect(401);

    const comum = await request(ctx.app).post('/api/auth/register').send(registerBody()).expect(201);
    await request(ctx.app)
      .get('/api/kyc/admin/pending')
      .set('Authorization', `Bearer ${comum.body.data.token}`)
      .expect(403);

    const admin = await request(ctx.app).post('/api/auth/register').send(registerBody({ email: ADMIN_EMAIL })).expect(201);
    await request(ctx.app)
      .get('/api/kyc/admin/pending')
      .set('Authorization', `Bearer ${admin.body.data.token}`)
      .expect(200);
  });

  // ------------------------------------------------- Política de senha
  it('rejeita senha comum e senha derivada do e-mail', async () => {
    const r1 = await request(ctx.app).post('/api/auth/register').send(registerBody({ password: 'senha123' })).expect(400);
    expect(r1.body.error.code).toBe('WEAK_PASSWORD');

    const r2 = await request(ctx.app)
      .post('/api/auth/register')
      .send(registerBody({ email: 'fulano@exemplo.com', password: 'fulano2026!' }))
      .expect(400);
    expect(r2.body.error.code).toBe('WEAK_PASSWORD');
  });

  // ------------------------------------------------- Força bruta (trava no banco)
  it('trava a conta+origem após falhas repetidas, com mensagem genérica', async () => {
    const body = registerBody();
    await request(ctx.app).post('/api/auth/register').send(body).expect(201);

    for (let i = 0; i < 3; i++) {
      const r = await request(ctx.app).post('/api/auth/login').send({ email: body.email, password: 'errada-123456' }).expect(401);
      expect(r.body.error.message).toBe('E-mail ou senha incorretos.'); // não revela se a conta existe
    }
    // 4ª tentativa — mesmo com a senha CERTA — é bloqueada (política completa em security-hardening.test.ts).
    const locked = await request(ctx.app).post('/api/auth/login').send({ email: body.email, password: body.password }).expect(429);
    expect(locked.body.error.code).toBe('TOO_MANY_ATTEMPTS');
  });

  // ------------------------------------------------- MFA TOTP (fluxo completo)
  it('cadastro TOTP exige reautenticação; login vira 2 passos; recuperação é uso único', async () => {
    const body = registerBody();
    const reg = await request(ctx.app).post('/api/auth/register').send(body).expect(201);
    const token = reg.body.data.token as string;

    // Reauth errada → 401; sem vazar nada.
    await request(ctx.app).post('/api/auth/mfa/totp/enroll').set('Authorization', `Bearer ${token}`).send({ password: 'errada-123456' }).expect(401);

    const enroll = await request(ctx.app).post('/api/auth/mfa/totp/enroll').set('Authorization', `Bearer ${token}`).send({ password: body.password }).expect(200);
    const secret = enroll.body.data.secret as string;
    expect(enroll.body.data.otpauthUrl).toContain('otpauth://totp/');

    // Confirmação com código errado falha; com código do "app" (gerado do segredo) passa.
    await request(ctx.app).post('/api/auth/mfa/totp/confirm').set('Authorization', `Bearer ${token}`).send({ code: '000000' }).expect(401);
    const confirm = await request(ctx.app).post('/api/auth/mfa/totp/confirm').set('Authorization', `Bearer ${token}`).send({ code: totpCode(secret) }).expect(200);
    const recovery = confirm.body.data.recoveryCodes as string[];
    expect(recovery).toHaveLength(8);

    const st = await request(ctx.app).get('/api/auth/mfa/status').set('Authorization', `Bearer ${token}`).expect(200);
    expect(st.body.data.enabled).toBe(true);

    // Login agora é 2 passos: devolve pendingToken, que NÃO autentica rota nenhuma.
    const step1 = await request(ctx.app).post('/api/auth/login').send({ email: body.email, password: body.password }).expect(200);
    expect(step1.body.data.mfaRequired).toBe(true);
    const pending = step1.body.data.pendingToken as string;
    expect(step1.body.data.token).toBeUndefined(); // nada de sessão plena no passo 1
    await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${pending}`).expect(401);

    // Código errado no passo 2 → 401; certo → sessão plena ROTACIONADA (token ≠ pending).
    await request(ctx.app).post('/api/auth/mfa/verify').set('Authorization', `Bearer ${pending}`).send({ code: '000000' }).expect(401);
    const step2 = await request(ctx.app).post('/api/auth/mfa/verify').set('Authorization', `Bearer ${pending}`).send({ code: totpCode(secret) }).expect(200);
    const full = step2.body.data.token as string;
    expect(full).not.toBe(pending);
    await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${full}`).expect(200);
    // O pendingToken foi consumido na rotação.
    await request(ctx.app).post('/api/auth/mfa/verify').set('Authorization', `Bearer ${pending}`).send({ code: totpCode(secret) }).expect(401);

    // Código de recuperação: funciona uma única vez.
    const l2 = await request(ctx.app).post('/api/auth/login').send({ email: body.email, password: body.password }).expect(200);
    const v2 = await request(ctx.app).post('/api/auth/mfa/verify').set('Authorization', `Bearer ${l2.body.data.pendingToken}`).send({ code: recovery[0] }).expect(200);
    expect(v2.body.data.token).toBeTruthy();
    const l3 = await request(ctx.app).post('/api/auth/login').send({ email: body.email, password: body.password }).expect(200);
    await request(ctx.app).post('/api/auth/mfa/verify').set('Authorization', `Bearer ${l3.body.data.pendingToken}`).send({ code: recovery[0] }).expect(401);

    // Desativar exige senha + código válido.
    await request(ctx.app).post('/api/auth/mfa/totp/disable').set('Authorization', `Bearer ${full}`).send({ password: body.password, code: '000000' }).expect(401);
    await request(ctx.app).post('/api/auth/mfa/totp/disable').set('Authorization', `Bearer ${full}`).send({ password: body.password, code: totpCode(secret) }).expect(200);
    const l4 = await request(ctx.app).post('/api/auth/login').send({ email: body.email, password: body.password }).expect(200);
    expect(l4.body.data.token).toBeTruthy(); // MFA desativado → login volta a 1 passo
    const st2 = await request(ctx.app).get('/api/auth/mfa/status').set('Authorization', `Bearer ${l4.body.data.token}`).expect(200);
    expect(st2.body.data.enabled).toBe(false);
  });

  // ------------------------------------------------- Revogação centralizada
  it('logout-all revoga todas as sessões do usuário', async () => {
    const body = registerBody();
    const s1 = await request(ctx.app).post('/api/auth/register').send(body).expect(201);
    const s2 = await request(ctx.app).post('/api/auth/login').send({ email: body.email, password: body.password }).expect(200);

    await request(ctx.app).post('/api/auth/logout-all').set('Authorization', `Bearer ${s1.body.data.token}`).expect(200);
    await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${s1.body.data.token}`).expect(401);
    await request(ctx.app).get('/api/auth/me').set('Authorization', `Bearer ${s2.body.data.token}`).expect(401);
  });
});

describe('MFA obrigatório para admin (MFA_REQUIRED_FOR_ADMIN=true)', () => {
  let ctx: Awaited<ReturnType<typeof buildTestApp>>;

  beforeAll(async () => {
    ctx = await buildTestApp({ ADMIN_EMAILS: ADMIN_EMAIL, MFA_TOTP_KEY: MFA_KEY, MFA_REQUIRED_FOR_ADMIN: 'true' });
  });
  afterAll(async () => {
    await ctx.close();
  });

  it('admin sem MFA é barrado; com MFA verificado passa — sem exceção por rota', async () => {
    const body = registerBody({ email: ADMIN_EMAIL });
    const reg = await request(ctx.app).post('/api/auth/register').send(body).expect(201);
    const token = reg.body.data.token as string;

    // Sem autenticador cadastrado → 403 (nem com sessão válida de admin).
    const denied = await request(ctx.app).get('/api/kyc/admin/pending').set('Authorization', `Bearer ${token}`).expect(403);
    expect(denied.body.error.code).toBe('MFA_ENROLLMENT_REQUIRED');

    // Cadastra e confirma o TOTP — a sessão que provou posse vira MFA-verificada.
    const enroll = await request(ctx.app).post('/api/auth/mfa/totp/enroll').set('Authorization', `Bearer ${token}`).send({ password: body.password }).expect(200);
    const secret = enroll.body.data.secret as string;
    await request(ctx.app).post('/api/auth/mfa/totp/confirm').set('Authorization', `Bearer ${token}`).send({ code: totpCode(secret) }).expect(200);
    await request(ctx.app).get('/api/kyc/admin/pending').set('Authorization', `Bearer ${token}`).expect(200);

    // Login novo: só passa na rota admin após o passo 2 do MFA.
    const step1 = await request(ctx.app).post('/api/auth/login').send({ email: body.email, password: body.password }).expect(200);
    const step2 = await request(ctx.app)
      .post('/api/auth/mfa/verify')
      .set('Authorization', `Bearer ${step1.body.data.pendingToken}`)
      .send({ code: totpCode(secret) })
      .expect(200);
    await request(ctx.app).get('/api/kyc/admin/pending').set('Authorization', `Bearer ${step2.body.data.token}`).expect(200);
  });

  it('cadastro de MFA é negado quando MFA_TOTP_KEY não está configurada', async () => {
    const semChave = await buildTestApp({ ADMIN_EMAILS: ADMIN_EMAIL });
    try {
      const reg = await request(semChave.app).post('/api/auth/register').send(registerBody()).expect(201);
      const r = await request(semChave.app)
        .post('/api/auth/mfa/totp/enroll')
        .set('Authorization', `Bearer ${reg.body.data.token}`)
        .send({ password: GOOD_PASSWORD })
        .expect(403);
      expect(r.body.error.code).toBe('MFA_NOT_CONFIGURED');
    } finally {
      await semChave.close();
    }
  });
});
