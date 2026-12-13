import zlib from 'node:zlib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isValidCpf, isValidCnpj, validateCpfCnpj } from '../src/modules/kyc/cpf-cnpj.js';
import { buildTestApp, solanaAddress, validCpf } from './helpers.js';

const VALID_CPF = '52998224725';
const VALID_CNPJ = '11444777000161';
const ADMIN_EMAIL = 'admin@exemplo.com';

// ---- Gera um PNG válido (≥300px, alta entropia → >8 KB) que passa na qualificação do documento. ----
function crc32(buf: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (~c) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makePng(w = 400, h = 400): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const raw = Buffer.alloc(h * (1 + w * 3));
  let s = 123456789;
  for (let y = 0; y < h; y++) {
    raw[y * (1 + w * 3)] = 0; // filtro
    for (let x = 0; x < w * 3; x++) { s = (s * 1103515245 + 12345) & 0x7fffffff; raw[y * (1 + w * 3) + 1 + x] = s & 0xff; }
  }
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))]);
}
const IMG = 'data:image/png;base64,' + makePng().toString('base64');
const TINY_IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

describe('Validação de CPF/CNPJ', () => {
  it('aceita CPF/CNPJ válidos e rejeita inválidos', () => {
    expect(isValidCpf(VALID_CPF)).toBe(true);
    expect(isValidCpf('11111111111')).toBe(false);
    expect(isValidCpf('12345678900')).toBe(false);
    expect(isValidCnpj(VALID_CNPJ)).toBe(true);
    expect(validateCpfCnpj('529.982.247-25')).toEqual({ kind: 'cpf', digits: VALID_CPF });
    expect(validateCpfCnpj('11.444.777/0001-61')).toEqual({ kind: 'cnpj', digits: VALID_CNPJ });
    expect(validateCpfCnpj('123')).toBeNull();
  });
});

function registerBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Usuária KYC', email: `kyc-${Math.random().toString(36).slice(2, 8)}@exemplo.com`,
    phoneDdi: '55', phoneNumber: '11912345678', wallet: solanaAddress(), password: 'senha-forte-123',
    cpfCnpj: validCpf(),
    ...overrides,
  };
}

describe('KYC manual — envio, qualificação e revisão', () => {
  type Ctx = Awaited<ReturnType<typeof buildTestApp>>;
  let ctx: Ctx;
  let adminToken: string;
  beforeAll(async () => {
    ctx = await buildTestApp({ VERIFY_RESEND_COOLDOWN_SECONDS: '0', ADMIN_EMAILS: ADMIN_EMAIL });
    adminToken = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: ADMIN_EMAIL }))).body.data.token;
  });
  afterAll(async () => { await ctx.close(); });
  const api = () => request(ctx.app);
  const asAdmin = (m: 'get' | 'post', path: string) => api()[m](path).set('Authorization', `Bearer ${adminToken}`);
  const newUserToken = async () => (await api().post('/api/auth/register').send(registerBody())).body.data.token as string;

  it('submit RG com imagem válida → pending', async () => {
    const token = await newUserToken();
    const res = await api().post('/api/kyc/submit').set('Authorization', `Bearer ${token}`).send({ cpfCnpj: '529.982.247-25', document: IMG, selfie: IMG, docType: 'rg' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('pending');
    expect(res.body.data.cpfCnpj).toMatch(/^529\.\*\*\*\.\*\*\*-25$/);
  });

  it('rejeita: CPF inválido, tipo ausente, documento minúsculo e não-imagem', async () => {
    const token = await newUserToken();
    expect((await api().post('/api/kyc/submit').set('Authorization', `Bearer ${token}`).send({ cpfCnpj: '12345678900', document: IMG, selfie: IMG, docType: 'rg' })).body.error.code).toBe('CPF_CNPJ_INVALID');
    expect((await api().post('/api/kyc/submit').set('Authorization', `Bearer ${token}`).send({ cpfCnpj: VALID_CPF, document: IMG, selfie: IMG })).status).toBe(400); // sem docType
    expect((await api().post('/api/kyc/submit').set('Authorization', `Bearer ${token}`).send({ cpfCnpj: VALID_CPF, document: IMG, docType: 'rg' })).status).toBe(400); // sem selfie
    expect((await api().post('/api/kyc/submit').set('Authorization', `Bearer ${token}`).send({ cpfCnpj: VALID_CPF, document: TINY_IMG, selfie: IMG, docType: 'rg' })).body.error.code).toMatch(/KYC_DOC_(LOW_RES|TOO_SMALL)/);
    expect((await api().post('/api/kyc/submit').set('Authorization', `Bearer ${token}`).send({ cpfCnpj: VALID_CPF, document: IMG, selfie: TINY_IMG, docType: 'rg' })).body.error.code).toBe('KYC_SELFIE_LOW_QUALITY');
    expect((await api().post('/api/kyc/submit').set('Authorization', `Bearer ${token}`).send({ cpfCnpj: VALID_CPF, document: 'data:application/pdf;base64,JVBERi0=', selfie: IMG, docType: 'cnh' })).body.error.code).toBe('KYC_DOC_INVALID');
    expect((await api().post('/api/kyc/submit').send({ cpfCnpj: VALID_CPF, document: IMG, selfie: IMG, docType: 'rg' })).status).toBe(401); // sem Bearer
  });

  it('admin (login): vê tipo do doc na fila, baixa o documento e aprova; não-admin barrado', async () => {
    const reg = await api().post('/api/auth/register').send(registerBody());
    const token = reg.body.data.token; const userId = reg.body.data.user.id;
    await api().post('/api/kyc/submit').set('Authorization', `Bearer ${token}`).send({ cpfCnpj: VALID_CNPJ, document: IMG, selfie: IMG, docType: 'cnh' });

    expect((await api().get('/api/kyc/admin/pending')).status).toBe(401);
    expect((await api().get('/api/kyc/admin/pending').set('Authorization', `Bearer ${token}`)).status).toBe(403);

    const pend = await asAdmin('get', '/api/kyc/admin/pending');
    expect(pend.status).toBe(200);
    const mine = pend.body.data.find((p: { userId: string }) => p.userId === userId);
    expect(mine).toBeTruthy();
    expect(mine.docType).toBe('cnh');

    expect((await asAdmin('get', `/api/kyc/admin/${userId}/document`)).headers['content-type']).toMatch(/^image\/png/);
    expect((await asAdmin('get', `/api/kyc/admin/${userId}/document?kind=selfie`)).headers['content-type']).toMatch(/^image\/png/);
    const review = await asAdmin('post', `/api/kyc/admin/${userId}/review`).send({ decision: 'approve' });
    expect(review.body.data.status).toBe('approved');
    const st = await api().get('/api/kyc/status').set('Authorization', `Bearer ${token}`);
    expect(st.body.data.status).toBe('approved');
  });
});

describe('Gate de KYC na compra com Pix (KYC_REQUIRED_FOR_P2P=true)', () => {
  type Ctx = Awaited<ReturnType<typeof buildTestApp>>;
  let ctx: Ctx;
  let adminToken: string;
  beforeAll(async () => {
    ctx = await buildTestApp({ KYC_REQUIRED_FOR_P2P: 'true', VERIFY_RESEND_COOLDOWN_SECONDS: '0', ADMIN_EMAILS: ADMIN_EMAIL });
    adminToken = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: ADMIN_EMAIL }))).body.data.token;
  });
  afterAll(async () => { await ctx.close(); });
  const api = () => request(ctx.app);
  const order = () => ({ assetSymbol: 'BDC', fiatAmount: 100, userWalletAddress: solanaAddress() });

  it('sem token → 401', async () => {
    expect((await api().post('/api/p2p/orders').send(order())).status).toBe(401);
  });

  it('pendente → 403; após admin aprovar → 201', async () => {
    const reg = await api().post('/api/auth/register').send(registerBody());
    const token = reg.body.data.token;
    await api().post('/api/kyc/submit').set('Authorization', `Bearer ${token}`).send({ cpfCnpj: VALID_CPF, document: IMG, selfie: IMG, docType: 'rg' });
    expect((await api().post('/api/p2p/orders').set('Authorization', `Bearer ${token}`).send(order())).status).toBe(403);
    await api().post(`/api/kyc/admin/${reg.body.data.user.id}/review`).set('Authorization', `Bearer ${adminToken}`).send({ decision: 'approve' });
    const ok = await api().post('/api/p2p/orders').set('Authorization', `Bearer ${token}`).send(order());
    expect(ok.status).toBe(201);
  });
});
