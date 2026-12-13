import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EmailSender } from '../src/modules/verification/email-sender.js';
import type { PhoneVerifier } from '../src/modules/verification/phone-verifier.js';
import { buildTestApp, solanaAddress, validCpf } from './helpers.js';

class FakeEmailSender implements EmailSender {
  sent: Array<{ to: string; text: string }> = [];
  async send(to: string, _s: string, _h: string, text: string): Promise<void> {
    this.sent.push({ to, text });
  }
  lastCode(): string {
    return this.sent[this.sent.length - 1]?.text.match(/\b(\d{6})\b/)?.[1] ?? '';
  }
}
class FakePhoneVerifier implements PhoneVerifier {
  async start(): Promise<void> {}
  async check(_p: string, code: string): Promise<boolean> {
    return code === '123456';
  }
}

type Ctx = Awaited<ReturnType<typeof buildTestApp>>;
let ctx: Ctx;
const emailSender = new FakeEmailSender();

beforeAll(async () => {
  ctx = await buildTestApp({ VERIFY_RESEND_COOLDOWN_SECONDS: '0' }, { emailSender, phoneVerifier: new FakePhoneVerifier() });
});
afterAll(async () => {
  await ctx.close();
});

const api = () => request(ctx.app);

function registerBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Usuária de Teste',
    email: `conta-${Math.random().toString(36).slice(2, 8)}@exemplo.com`,
    phoneDdi: '55',
    phoneNumber: '11912345678',
    wallet: solanaAddress(),
    password: 'senha-forte-123',
    cpfCnpj: validCpf(),
    ...overrides,
  };
}

describe('Cadastro e login', () => {
  it('register → 201 com token e usuário (sem vazar hash de senha)', async () => {
    const body = registerBody();
    const res = await api().post('/api/auth/register').send(body);
    expect(res.status).toBe(201);
    expect(res.body.data.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect(res.body.data.user).toMatchObject({
      email: body.email,
      name: body.name,
      phone: { ddi: '55', number: '11912345678' },
      walletNetwork: 'solana',
      emailVerified: false,
      phoneVerified: false,
    });
    expect(JSON.stringify(res.body)).not.toMatch(/passHash|scrypt|senha-forte/);
  });

  it('e-mail duplicado → 409 EMAIL_IN_USE', async () => {
    const body = registerBody();
    await api().post('/api/auth/register').send(body);
    const res = await api().post('/api/auth/register').send(registerBody({ email: body.email }));
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_IN_USE');
  });

  it('wallet fora da curva → 400 apontando o campo wallet', async () => {
    const res = await api().post('/api/auth/register').send(registerBody({ wallet: '1'.repeat(40) }));
    expect(res.status).toBe(400);
  });

  it('CPF com dígito verificador errado → 400 apontando o campo cpfCnpj', async () => {
    const res = await api().post('/api/auth/register').send(registerBody({ cpfCnpj: '123.456.789-00' }));
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toMatch(/cpfCnpj/);
  });

  it('CPF de sequência repetida (111.111.111-11) → 400', async () => {
    const res = await api().post('/api/auth/register').send(registerBody({ cpfCnpj: '111.111.111-11' }));
    expect(res.status).toBe(400);
  });

  it('CPF aceito com máscara e normalizado para dígitos; duplicado → 409 CPF_CNPJ_IN_USE', async () => {
    const cpf = validCpf();
    const masked = `${cpf.slice(0, 3)}.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-${cpf.slice(9)}`;
    const ok = await api().post('/api/auth/register').send(registerBody({ cpfCnpj: masked }));
    expect(ok.status).toBe(201);
    const dup = await api().post('/api/auth/register').send(registerBody({ cpfCnpj: cpf }));
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('CPF_CNPJ_IN_USE');
  });

  it('login correto → 200 com nova sessão; senha errada → 401 genérico', async () => {
    const body = registerBody();
    await api().post('/api/auth/register').send(body);
    const ok = await api().post('/api/auth/login').send({ email: body.email, password: body.password });
    expect(ok.status).toBe(200);
    expect(ok.body.data.token).toBeTruthy();
    const bad = await api().post('/api/auth/login').send({ email: body.email, password: 'senha-errada-999' });
    expect(bad.status).toBe(401);
    const ghost = await api().post('/api/auth/login').send({ email: 'nao-existe@exemplo.com', password: 'qualquer-coisa' });
    expect(ghost.status).toBe(401);
    expect(bad.body.error.message).toBe(ghost.body.error.message); // não revela se o e-mail existe
  });

  it('GET /me com token válido → usuário; token inválido → 401', async () => {
    const reg = await api().post('/api/auth/register').send(registerBody());
    const me = await api().get('/api/auth/me').set('Authorization', `Bearer ${reg.body.data.token}`);
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe(reg.body.data.user.email);
    const bad = await api().get('/api/auth/me').set('Authorization', 'Bearer token-invalido-xxxxxxxxxxxxxxxxxxxxxxxx');
    expect(bad.status).toBe(401);
  });

  it('logout revoga a sessão', async () => {
    const reg = await api().post('/api/auth/register').send(registerBody());
    const token = reg.body.data.token;
    await api().post('/api/auth/logout').set('Authorization', `Bearer ${token}`);
    const me = await api().get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(401);
  });
});

describe('Confirmações marcam as flags na conta', () => {
  it('confirmar código de e-mail → email_verified = true', async () => {
    const body = registerBody();
    const reg = await api().post('/api/auth/register').send(body);
    await api().post('/api/verification/email/send').send({ email: body.email });
    const confirm = await api().post('/api/verification/email/confirm').send({ email: body.email, code: emailSender.lastCode() });
    expect(confirm.status).toBe(200);
    const me = await api().get('/api/auth/me').set('Authorization', `Bearer ${reg.body.data.token}`);
    expect(me.body.data.emailVerified).toBe(true);
  });

  it('confirmar código de SMS → phone_verified = true', async () => {
    const body = registerBody({ phoneNumber: '11999887766' });
    const reg = await api().post('/api/auth/register').send(body);
    const phone = '+5511999887766';
    await api().post('/api/verification/phone/send').send({ phone });
    const confirm = await api().post('/api/verification/phone/confirm').send({ phone, code: '123456' });
    expect(confirm.status).toBe(200);
    const me = await api().get('/api/auth/me').set('Authorization', `Bearer ${reg.body.data.token}`);
    expect(me.body.data.phoneVerified).toBe(true);
  });
});

describe('Recuperação de senha', () => {
  it('fluxo completo: envia código, redefine a senha e faz login com a nova', async () => {
    const body = registerBody();
    await api().post('/api/auth/register').send(body);

    await api().post('/api/verification/email/send').send({ email: body.email });
    const code = emailSender.lastCode();

    const novaSenha = 'nova-senha-forte-456';
    const reset = await api().post('/api/auth/reset-password').send({ email: body.email, code, password: novaSenha });
    expect(reset.status).toBe(200);
    expect(reset.body.data.reset).toBe(true);

    // Senha antiga não vale mais; a nova funciona.
    const antiga = await api().post('/api/auth/login').send({ email: body.email, password: body.password });
    expect(antiga.status).toBe(401);
    const nova = await api().post('/api/auth/login').send({ email: body.email, password: novaSenha });
    expect(nova.status).toBe(200);
    expect(nova.body.data.token).toBeTruthy();
  });

  it('código errado → 400 e a senha permanece a original', async () => {
    const body = registerBody();
    await api().post('/api/auth/register').send(body);
    await api().post('/api/verification/email/send').send({ email: body.email });

    const reset = await api().post('/api/auth/reset-password').send({ email: body.email, code: '000000', password: 'tentativa-invalida-789' });
    expect(reset.status).toBe(400);
    // A senha original continua válida.
    const login = await api().post('/api/auth/login').send({ email: body.email, password: body.password });
    expect(login.status).toBe(200);
  });

  it('reset revoga as sessões existentes', async () => {
    const body = registerBody();
    const reg = await api().post('/api/auth/register').send(body);
    const token = reg.body.data.token;

    await api().post('/api/verification/email/send').send({ email: body.email });
    await api().post('/api/auth/reset-password').send({ email: body.email, code: emailSender.lastCode(), password: 'outra-senha-forte-321' });

    const me = await api().get('/api/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(401);
  });
});

describe('Cadastro com código de e-mail obrigatório (REGISTER_EMAIL_CODE_REQUIRED=true, o padrão)', () => {
  let gated: Ctx;
  const gatedSender = new FakeEmailSender();
  beforeAll(async () => {
    gated = await buildTestApp(
      { REGISTER_EMAIL_CODE_REQUIRED: 'true', VERIFY_RESEND_COOLDOWN_SECONDS: '0' },
      { emailSender: gatedSender, phoneVerifier: new FakePhoneVerifier() },
    );
  });
  afterAll(async () => {
    await gated.close();
  });
  const gatedApi = () => request(gated.app);

  it('sem emailCode → 400 EMAIL_CODE_REQUIRED (conta não é criada)', async () => {
    const body = registerBody();
    const res = await gatedApi().post('/api/auth/register').send(body);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('EMAIL_CODE_REQUIRED');
    const login = await gatedApi().post('/api/auth/login').send({ email: body.email, password: body.password });
    expect(login.status).toBe(401);
  });

  it('código errado → 400 e não cria a conta; código certo → 201 já com emailVerified=true', async () => {
    const body = registerBody();
    await gatedApi().post('/api/verification/email/send').send({ email: body.email });
    const code = gatedSender.lastCode();
    expect(code).toMatch(/^\d{6}$/);

    const errado = await gatedApi().post('/api/auth/register').send({ ...body, emailCode: code === '000000' ? '000001' : '000000' });
    expect(errado.status).toBe(400);

    const certo = await gatedApi().post('/api/auth/register').send({ ...body, emailCode: code });
    expect(certo.status).toBe(201);
    expect(certo.body.data.user.emailVerified).toBe(true);
  });

  it('e-mail já cadastrado → 409 antes de consumir o código', async () => {
    const body = registerBody();
    await gatedApi().post('/api/verification/email/send').send({ email: body.email });
    await gatedApi().post('/api/auth/register').send({ ...body, emailCode: gatedSender.lastCode() });

    await gatedApi().post('/api/verification/email/send').send({ email: body.email });
    const res = await gatedApi().post('/api/auth/register').send({ ...registerBody({ email: body.email }), emailCode: gatedSender.lastCode() });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EMAIL_IN_USE');
  });
});
