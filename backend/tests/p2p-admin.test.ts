import { randomBytes } from 'node:crypto';
import bs58 from 'bs58';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, solanaAddress, validCpf } from './helpers.js';

const ADMIN_EMAIL = 'operador@exemplo.com';

function registerBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Pessoa Teste', email: `p2p-${Math.random().toString(36).slice(2, 8)}@exemplo.com`,
    phoneDdi: '55', phoneNumber: '11912345678', wallet: solanaAddress(), password: 'senha-forte-123',
    cpfCnpj: validCpf(),
    ...overrides,
  };
}
const signature = () => bs58.encode(randomBytes(64));

describe('Painel do operador — ordens Pix', () => {
  type Ctx = Awaited<ReturnType<typeof buildTestApp>>;
  let ctx: Ctx;
  let adminToken: string;
  let userToken: string;
  beforeAll(async () => {
    ctx = await buildTestApp({ ADMIN_EMAILS: ADMIN_EMAIL });
    adminToken = (await request(ctx.app).post('/api/auth/register').send(registerBody({ email: ADMIN_EMAIL }))).body.data.token;
    userToken = (await request(ctx.app).post('/api/auth/register').send(registerBody())).body.data.token;
  });
  afterAll(async () => { await ctx.close(); });

  const api = () => request(ctx.app);
  const asAdmin = (m: 'get' | 'post', path: string) => api()[m](path).set('Authorization', `Bearer ${adminToken}`);
  const newOrder = async () =>
    (await api().post('/api/p2p/orders').send({ assetSymbol: 'bdc', fiatAmount: 100, userWalletAddress: solanaAddress() })).body.data.id as string;

  it('nega quem não é administrador (sem token → 401; usuário comum → 403)', async () => {
    const id = await newOrder();
    expect((await api().get('/api/p2p/admin/orders')).status).toBe(401);
    expect((await api().get('/api/p2p/admin/orders').set('Authorization', `Bearer ${userToken}`)).status).toBe(403);
    const semAcesso = await api().post(`/api/p2p/admin/orders/${id}/confirm-payment`).set('Authorization', `Bearer ${userToken}`).send({});
    expect(semAcesso.status).toBe(403);
    expect((await api().get(`/api/p2p/orders/${id}`)).body.data.status).toBe('PENDING');
  });

  it('lista as ordens e filtra por status', async () => {
    const id = await newOrder();
    const all = await asAdmin('get', '/api/p2p/admin/orders');
    expect(all.status).toBe(200);
    expect(all.body.meta.autoSettle).toBe(false);
    const row = all.body.data.find((o: { id: string }) => o.id === id);
    expect(row).toMatchObject({ status: 'PENDING', overdue: false, assetSymbol: 'BDC', fiatAmount: '100.00', custodyTxHash: null });
    expect(row.paymentTxid).toBeTruthy();
    const paid = await asAdmin('get', '/api/p2p/admin/orders?status=paid');
    expect(paid.body.data.every((o: { status: string }) => o.status === 'PAID')).toBe(true);
    expect((await asAdmin('get', '/api/p2p/admin/orders?status=xyz')).status).toBe(400);
  });

  it('confirma o pagamento e registra a entrega MANUAL com a transação informada', async () => {
    const id = await newOrder();
    // Não entrega antes de o pagamento estar confirmado.
    expect((await asAdmin('post', `/api/p2p/admin/orders/${id}/deliver`).send({ txHash: signature() })).status).toBe(409);

    const paid = await asAdmin('post', `/api/p2p/admin/orders/${id}/confirm-payment`).send({ paymentReference: 'E2E-123' });
    expect(paid.status).toBe(200);
    expect(paid.body.data.status).toBe('PAID');
    expect(paid.body.data.payment.reference).toBe('E2E-123');

    const invalido = await asAdmin('post', `/api/p2p/admin/orders/${id}/deliver`).send({ txHash: 'nao-e-uma-assinatura' });
    expect(invalido.status).toBe(400);
    expect(invalido.body.error.code).toBe('INVALID_TX_HASH');

    const sig = signature();
    const done = await asAdmin('post', `/api/p2p/admin/orders/${id}/deliver`).send({ txHash: sig });
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe('COMPLETED');
    expect(done.body.data.custody.txHash).toBe(sig);
    const last = done.body.data.timeline.at(-1);
    expect(last.note).toMatch(/envio manual/);
    expect(last.note).not.toMatch(/simulado/);

    // A mesma transação não pode quitar outra ordem.
    const outra = await newOrder();
    await asAdmin('post', `/api/p2p/admin/orders/${outra}/confirm-payment`).send({});
    const repetida = await asAdmin('post', `/api/p2p/admin/orders/${outra}/deliver`).send({ txHash: sig });
    expect(repetida.status).toBe(409);
    expect(repetida.body.error.code).toBe('TX_HASH_ALREADY_USED');
    expect((await api().get(`/api/p2p/orders/${outra}`)).body.data.status).toBe('PAID');
  });

  it('sem txHash, a entrega usa o dispatcher (automática)', async () => {
    const id = await newOrder();
    await asAdmin('post', `/api/p2p/admin/orders/${id}/confirm-payment`).send({});
    const done = await asAdmin('post', `/api/p2p/admin/orders/${id}/deliver`).send({});
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe('COMPLETED');
    expect(done.body.data.custody.txHash).toBeTruthy();
  });

  it('cancela ordem pendente; não cancela ordem já paga', async () => {
    const id = await newOrder();
    const cancel = await asAdmin('post', `/api/p2p/admin/orders/${id}/cancel`).send({});
    expect(cancel.body.data.status).toBe('CANCELLED');

    const paga = await newOrder();
    await asAdmin('post', `/api/p2p/admin/orders/${paga}/confirm-payment`).send({});
    expect((await asAdmin('post', `/api/p2p/admin/orders/${paga}/cancel`).send({})).status).toBe(409);
  });
});
