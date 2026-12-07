import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, solanaAddress, WEBHOOK_SECRET } from './helpers.js';

type Ctx = Awaited<ReturnType<typeof buildTestApp>>;
let ctx: Ctx;
beforeAll(async () => { ctx = await buildTestApp(); });
afterAll(async () => { await ctx.close(); });
const api = () => request(ctx.app);
const auth = (r: request.Test) => r.set('x-webhook-secret', WEBHOOK_SECRET);

describe('Taxas de Transações do cofre (/api/cofre-fees)', () => {
  it('GET de mint sem config → modelo off (usa a taxa atual do pool)', async () => {
    const res = await api().get('/api/cofre-fees/' + solanaAddress());
    expect(res.status).toBe(200);
    expect(res.body.model).toBe('off');
    expect(res.body.effective.totalBps).toBe(null);
    expect(res.body.effective.casaBps).toBe(0);
  });

  it('modelo único: 5,5% = 1,5% Casa + 4% distribuição', async () => {
    const mint = solanaAddress();
    const res = await auth(api().post('/api/cofre-fees')).send({ tokenMint: mint, model: 'unica', casaRecipient: solanaAddress() });
    expect(res.status).toBe(200);
    expect(res.body.effective).toMatchObject({ totalBps: 550, casaBps: 150, holdersBps: 400, automatic: false });
    const got = await api().get('/api/cofre-fees/' + mint);
    expect(got.body.model).toBe('unica');
  });

  it('modelo único SEM carteira da Casa → 400', async () => {
    const res = await auth(api().post('/api/cofre-fees')).send({ tokenMint: solanaAddress(), model: 'unica' });
    expect(res.status).toBe(400);
  });

  it('modelo evolutivo: escada automática 5,5%→10% com 1,5% Casa fixo', async () => {
    const mint = solanaAddress();
    const res = await auth(api().post('/api/cofre-fees')).send({ tokenMint: mint, model: 'evolutiva', casaRecipient: solanaAddress() });
    expect(res.status).toBe(200);
    expect(res.body.effective).toMatchObject({
      totalBps: null,
      casaBps: 150,
      holdersBps: null,
      automatic: true,
      minTotalBps: 550,
      maxTotalBps: 1000,
    });
  });

  it('modelo evolutivo SEM carteira da Casa → 400 (ambos os modos cobram 1,5%)', async () => {
    const res = await auth(api().post('/api/cofre-fees')).send({ tokenMint: solanaAddress(), model: 'evolutiva' });
    expect(res.status).toBe(400);
  });

  it('imutável: regravar o mesmo mint → 409', async () => {
    const mint = solanaAddress();
    const first = await auth(api().post('/api/cofre-fees')).send({ tokenMint: mint, model: 'unica', casaRecipient: solanaAddress() });
    expect(first.status).toBe(200);
    const second = await auth(api().post('/api/cofre-fees')).send({ tokenMint: mint, model: 'evolutiva', casaRecipient: solanaAddress() });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('COFRE_FEE_IMMUTABLE');
    // a config original permanece inalterada
    const got = await api().get('/api/cofre-fees/' + mint);
    expect(got.body.model).toBe('unica');
  });

  it('POST sem webhook secret → 401', async () => {
    const res = await api().post('/api/cofre-fees').send({ tokenMint: solanaAddress(), model: 'off' });
    expect(res.status).toBe(401);
  });
});
