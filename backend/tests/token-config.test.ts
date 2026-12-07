import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildTestApp, solanaAddress } from './helpers.js';

type Ctx = Awaited<ReturnType<typeof buildTestApp>>;
let ctx: Ctx;

beforeAll(async () => {
  ctx = await buildTestApp();
});
afterAll(async () => {
  await ctx.close();
});

const api = () => request(ctx.app);

/** Config mínima válida (SPL clássico, sem taxa). */
function validConfig(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Casa da Moeda Token',
    symbol: 'CMT',
    imageUrl: 'https://exemplo.org/img.png',
    category: 'utility_token',
    standard: 'spl',
    ...overrides,
  };
}

describe('POST /api/token-configs', () => {
  it('cria config SPL mínima e devolve imageLocked=true', async () => {
    const res = await api().post('/api/token-configs').send(validConfig());
    expect(res.status).toBe(201);
    expect(res.body.id).toBeTruthy();
    expect(res.body.symbol).toBe('CMT');
    expect(res.body.category).toBe('utility_token');
    expect(res.body.standard).toBe('spl');
    expect(res.body.imageLocked).toBe(true);
    expect(res.body.status).toBe('LOCKED');
  });

  it('taxa de transação > 0 exige standard token-2022', async () => {
    const spl = await api()
      .post('/api/token-configs')
      .send(validConfig({ transferFeeBps: 100, feeRecipients: [{ wallet: solanaAddress(), bps: 10000 }] }));
    expect(spl.status).toBe(400);

    const t22 = await api()
      .post('/api/token-configs')
      .send(validConfig({ standard: 'token-2022', transferFeeBps: 100, feeRecipients: [{ wallet: solanaAddress(), bps: 10000 }] }));
    expect(t22.status).toBe(201);
    expect(t22.body.transferFeeBps).toBe(100);
  });

  it('soma dos bps das carteiras de taxa deve ser 10000', async () => {
    const res = await api()
      .post('/api/token-configs')
      .send(
        validConfig({
          standard: 'token-2022',
          transferFeeBps: 200,
          feeRecipients: [
            { wallet: solanaAddress(), bps: 4000 },
            { wallet: solanaAddress(), bps: 4000 },
          ],
        }),
      );
    expect(res.status).toBe(400);
  });

  it('taxa acima de 10% → 400', async () => {
    const res = await api()
      .post('/api/token-configs')
      .send(validConfig({ standard: 'token-2022', transferFeeBps: 1500, feeRecipients: [{ wallet: solanaAddress(), bps: 10000 }] }));
    expect(res.status).toBe(400);
  });

  it('categoria inválida → 400', async () => {
    const res = await api().post('/api/token-configs').send(validConfig({ category: 'security_token' }));
    expect(res.status).toBe(400);
  });

  it('anti-baleia ativa exige limites > 0', async () => {
    const res = await api().post('/api/token-configs').send(validConfig({ antiWhaleEnabled: true, maxWalletBps: 0, maxTxBps: 0 }));
    expect(res.status).toBe(400);
    const ok = await api().post('/api/token-configs').send(validConfig({ antiWhaleEnabled: true, maxWalletBps: 200, maxTxBps: 100 }));
    expect(ok.status).toBe(201);
  });

  it('blacklist ativa com endereço inválido → 400', async () => {
    const res = await api()
      .post('/api/token-configs')
      .send(validConfig({ blacklistEnabled: true, blacklist: ['nao-eh-base58!!'] }));
    expect(res.status).toBe(400);
  });

  it('anti-baleia: carteiras isentas (máx. 32) persistem', async () => {
    const exempt = [solanaAddress(), solanaAddress()];
    const ok = await api()
      .post('/api/token-configs')
      .send(validConfig({ antiWhaleEnabled: true, maxWalletBps: 200, maxTxBps: 100, antiWhaleExempt: exempt }));
    expect(ok.status).toBe(201);
    expect(ok.body.antiWhaleExempt.length).toBe(2);

    const tooMany = Array.from({ length: 33 }, () => solanaAddress());
    const bad = await api()
      .post('/api/token-configs')
      .send(validConfig({ antiWhaleEnabled: true, maxWalletBps: 200, maxTxBps: 100, antiWhaleExempt: tooMany }));
    expect(bad.status).toBe(400);
  });
});

describe('GET/PATCH /api/token-configs/:id', () => {
  it('lê a config criada', async () => {
    const created = await api().post('/api/token-configs').send(validConfig({ symbol: 'RDX' }));
    const got = await api().get('/api/token-configs/' + created.body.id);
    expect(got.status).toBe(200);
    expect(got.body.symbol).toBe('RDX');
  });

  it('IMUTABILIDADE: alterar a imagem após criada → 409', async () => {
    const created = await api().post('/api/token-configs').send(validConfig({ symbol: 'IMG' }));
    const patch = await api()
      .patch('/api/token-configs/' + created.body.id)
      .send({ imageUrl: 'https://exemplo.org/outra.png' });
    expect(patch.status).toBe(409);
    expect(patch.body.error.code).toBe('IMMUTABLE_FIELD');
  });

  it('IMUTABILIDADE: trocar categoria/tipo após criada → 409', async () => {
    const created = await api().post('/api/token-configs').send(validConfig({ symbol: 'CAT' }));
    const cat = await api().patch('/api/token-configs/' + created.body.id).send({ category: 'crypto_currency' });
    expect(cat.status).toBe(409);
    const std = await api().patch('/api/token-configs/' + created.body.id).send({ standard: 'token-2022' });
    expect(std.status).toBe(409);
  });

  it('campos mutáveis (limites) podem ser atualizados', async () => {
    const created = await api().post('/api/token-configs').send(validConfig({ symbol: 'MUT' }));
    const patch = await api()
      .patch('/api/token-configs/' + created.body.id)
      .send({ antiWhaleEnabled: true, maxWalletBps: 300, maxTxBps: 150 });
    expect(patch.status).toBe(200);
    expect(patch.body.antiWhaleEnabled).toBe(true);
    expect(patch.body.maxWalletBps).toBe(300);
  });

  it('PATCH reenviando os MESMOS valores imutáveis não quebra (idempotente)', async () => {
    const created = await api().post('/api/token-configs').send(validConfig({ symbol: 'SAME' }));
    const patch = await api()
      .patch('/api/token-configs/' + created.body.id)
      .send({ symbol: 'SAME', category: 'utility_token', standard: 'spl', antiBotEnabled: true, antiBotWindowBlocks: 3 });
    expect(patch.status).toBe(200);
    expect(patch.body.antiBotEnabled).toBe(true);
  });
});
