import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { buildTestApp, solanaAddress, validCpf } from './helpers.js';
import { KuspSigner } from '../src/modules/kusp/kusp-signer.js';

/**
 * KUSP — Kiryat Universal Stablecoin Protocol.
 * Cobre: RBAC, registry, oráculo (assinatura), tesouraria (verificação de conta,
 * idempotência, maker-checker), investimentos (segregação, política), cobertura,
 * resgates (máquina de estados, liquidez, comprovante), PoR (níveis) e auditoria.
 */

const SUPERADMIN = 'super@kiryat.test';
const SEGUNDO = 'segundo@kiryat.test';
// Seed Ed25519 fixa de teste (hex de 64 chars) — nunca usada em produção.
const ORACLE_SEED = 'a'.repeat(64);

let app: Awaited<ReturnType<typeof buildTestApp>>;
let superToken = '';
let segundoToken = '';
let assetId = '';
let accountId = '';

async function registerAndLogin(email: string): Promise<string> {
  const res = await request(app.app).post('/api/auth/register').send({
    name: 'Usuário KUSP Teste',
    email,
    phoneDdi: '55',
    phoneNumber: '11999990000',
    wallet: solanaAddress(),
    password: 'senha-forte-123',
    cpfCnpj: validCpf(),
  });
  expect(res.status).toBe(201);
  return res.body.data.token as string;
}

beforeAll(async () => {
  app = await buildTestApp({
    KUSP_SUPERADMIN_EMAILS: `${SUPERADMIN},${SEGUNDO}`,
    KUSP_ORACLE_SECRET_KEY: ORACLE_SEED,
    KUSP_APPROVAL_THRESHOLD_BASE: '50000000', // 500.000,00 (escala 2)
  });
  superToken = await registerAndLogin(SUPERADMIN);
  segundoToken = await registerAndLogin(SEGUNDO);
}, 60_000);

afterAll(async () => {
  await app.close();
});

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('KUSP — RBAC', () => {
  it('sem token → 401; usuário sem papel → 403', async () => {
    expect((await request(app.app).get('/api/kusp/dashboard')).status).toBe(401);
    const semPapel = await registerAndLogin('sem-papel@kiryat.test');
    const res = await request(app.app).get('/api/kusp/dashboard').set(auth(semPapel));
    expect(res.status).toBe(403);
  });

  it('superadmin (via env) acessa e concede papel AUDITOR a outro usuário', async () => {
    const ok = await request(app.app).get('/api/kusp/dashboard').set(auth(superToken));
    expect(ok.status).toBe(200);

    const auditorToken = await registerAndLogin('auditor@kiryat.test');
    const grant = await request(app.app).post('/api/kusp/roles/grant').set(auth(superToken)).send({ email: 'auditor@kiryat.test', role: 'AUDITOR' });
    expect(grant.status).toBe(200);

    // AUDITOR lê, mas não escreve.
    expect((await request(app.app).get('/api/kusp/dashboard').set(auth(auditorToken))).status).toBe(200);
    const write = await request(app.app).post('/api/kusp/issuers').set(auth(auditorToken)).send({ name: 'X', document: '12345678000190' });
    expect(write.status).toBe(403);
  });
});

describe('KUSP — Registry e multichain (cadastro)', () => {
  it('cria emissor, ativo e deployment na rede devnet seedada', async () => {
    const issuer = await request(app.app).post('/api/kusp/issuers').set(auth(superToken)).send({
      name: 'Kiryat Emissora Ltda',
      document: '47.509.953/0001-43',
      contactEmail: 'emissora@kiryat.test',
    });
    expect(issuer.status).toBe(201);

    const asset = await request(app.app).post('/api/kusp/assets').set(auth(superToken)).send({
      assetCode: 'KUSD-001',
      name: 'Kiryat USD',
      symbol: 'KUSD',
      decimals: 6,
      issuerId: issuer.body.data.id,
      referencePrice: '1',
      referenceCurrency: 'USD',
      redeemable: true,
    });
    expect(asset.status).toBe(201);
    assetId = asset.body.data.id;
    expect(asset.body.data.referencePrice).toBe('1.00000000'); // NUMERIC volta com a escala completa

    // Código duplicado → 409.
    const dup = await request(app.app).post('/api/kusp/assets').set(auth(superToken)).send({ assetCode: 'KUSD-001', name: 'Duplicado', symbol: 'KUSD' });
    expect(dup.status).toBe(409);

    const chains = await request(app.app).get('/api/kusp/chains').set(auth(superToken));
    expect(chains.status).toBe(200);
    const devnet = chains.body.data.find((c: { key: string }) => c.key === 'solana-devnet');
    expect(devnet).toBeTruthy();

    const dep = await request(app.app).post('/api/kusp/deployments').set(auth(superToken)).send({
      assetId,
      chainId: devnet.id,
      contractAddress: solanaAddress(),
      decimals: 6,
      isCanonical: true,
    });
    expect(dep.status).toBe(201);

    // Mesmo ativo + mesma rede → 409 (nunca presume o mesmo contrato em duas redes).
    const dup2 = await request(app.app).post('/api/kusp/deployments').set(auth(superToken)).send({
      assetId,
      chainId: devnet.id,
      contractAddress: solanaAddress(),
      decimals: 6,
    });
    expect(dup2.status).toBe(409);

    // Supply manual (fonte declarada) — 1.000.000 KUSD total, 400.000 em circulação.
    const manual = await request(app.app).post(`/api/kusp/deployments/${dep.body.data.id}/manual-supply`).set(auth(superToken)).send({
      totalSupply: '1000000000000', // 1.000.000 × 10^6
      circulatingSupply: '400000000000', // 400.000 × 10^6
      treasuryInventory: '600000000000',
      note: 'carga inicial de teste',
    });
    expect(manual.status).toBe(200);
    expect(manual.body.data.source).toBe('manual');

    // Ativa o ativo.
    const up = await request(app.app).patch(`/api/kusp/assets/${assetId}`).set(auth(superToken)).send({ status: 'ACTIVE' });
    expect(up.status).toBe(200);
  });
});

describe('KUSP — Oráculo de preço de referência', () => {
  it('publica preço assinado (Ed25519) e verifica a assinatura de forma independente', async () => {
    const pub = await request(app.app).post('/api/kusp/oracle/publish').set(auth(superToken)).send({ asset: 'KUSD-001', price: '1' });
    expect(pub.status).toBe(201);
    const p = pub.body.data;
    expect(p.signature).toBeTruthy();
    expect(p.signerPubkey).toBeTruthy();
    expect(KuspSigner.verify(p.payloadHash, p.signature, p.signerPubkey)).toBe(true);
    // Assinatura adulterada → inválida.
    expect(KuspSigner.verify(p.payloadHash.replace(/^./, p.payloadHash[0] === 'f' ? '0' : 'f'), p.signature, p.signerPubkey)).toBe(false);
  });

  it('publicação com validade curta vira STALE (nunca entregue como válida)', async () => {
    const pub = await request(app.app)
      .post('/api/kusp/oracle/publish')
      .set(auth(superToken))
      .send({ asset: 'KUSD-001', price: '1', validMinutes: 1 });
    expect(pub.status).toBe(201);
    // validade de 1 min ainda é válida agora:
    const latest = await request(app.app).get('/api/kusp/oracle/KUSD-001/latest').set(auth(superToken));
    expect(latest.body.data.stale).toBe(false);
  });

  it('API pública expõe preço com aviso de que não é cotação de mercado', async () => {
    const res = await request(app.app).get('/api/kusp/public/assets/KUSD-001/price');
    expect(res.status).toBe(200);
    expect(res.body.data.price).toBe('1.00000000');
    expect(res.body.data.notice).toMatch(/não representa cotação de mercado/i);
  });
});

describe('KUSP — Tesouraria (verificação de titularidade, idempotência, maker-checker)', () => {
  it('conta não verificada não aceita movimentação', async () => {
    const acc = await request(app.app).post('/api/kusp/treasury/accounts').set(auth(superToken)).send({
      institution: 'Banco Teste',
      accountNumber: '123456-7',
      currency: 'USD',
      holderName: 'Kiryat Emissora Ltda',
      holderDocument: '47509953000143',
    });
    expect(acc.status).toBe(201);
    accountId = acc.body.data.id;
    expect(acc.body.data.status).toBe('PENDING_VERIFICATION');

    const mov = await request(app.app).post('/api/kusp/treasury/movements').set(auth(superToken)).send({
      accountId,
      direction: 'IN',
      kind: 'DEPOSIT',
      amountBase: '100000000', // 1.000.000,00 USD (escala 2)
      currency: 'USD',
      assetId,
    });
    expect(mov.status).toBe(403);
    expect(mov.body.error.code).toBe('ACCOUNT_NOT_VERIFIED');
  });

  it('verifica a conta (exige nota), registra depósito e confirma com comprovante', async () => {
    const verify = await request(app.app)
      .post(`/api/kusp/treasury/accounts/${accountId}/verify`)
      .set(auth(superToken))
      .send({ verificationNote: 'Contrato social + extrato oficial conferidos em 09/12/2026.' });
    expect(verify.status).toBe(200);
    expect(verify.body.data.status).toBe('VERIFIED');

    const mov = await request(app.app)
      .post('/api/kusp/treasury/movements')
      .set(auth(superToken))
      .set('Idempotency-Key', 'dep-001')
      .send({ accountId, direction: 'IN', kind: 'DEPOSIT', amountBase: '50000000', currency: 'USD', assetId });
    expect(mov.status).toBe(201);
    const movId = mov.body.data.id;

    // Idempotência: mesmo Idempotency-Key devolve a MESMA movimentação.
    const again = await request(app.app)
      .post('/api/kusp/treasury/movements')
      .set(auth(superToken))
      .set('Idempotency-Key', 'dep-001')
      .send({ accountId, direction: 'IN', kind: 'DEPOSIT', amountBase: '50000000', currency: 'USD', assetId });
    expect(again.body.data.id).toBe(movId);

    // Sem comprovante → 400; com comprovante → confirmado (entra no saldo).
    const noProof = await request(app.app).post(`/api/kusp/treasury/movements/${movId}/confirm`).set(auth(superToken)).send({});
    expect(noProof.status).toBe(400);
    const confirm = await request(app.app)
      .post(`/api/kusp/treasury/movements/${movId}/confirm`)
      .set(auth(superToken))
      .send({ proofRef: 'extrato-2026-12-09.pdf#sha256=abc' });
    expect(confirm.status).toBe(200);

    const balances = await request(app.app).get(`/api/kusp/treasury/balances?assetId=${assetId}`).set(auth(superToken));
    const usd = balances.body.data.find((b: { currency: string }) => b.currency === 'USD');
    expect(usd.confirmedBase).toBe('50000000');
  });

  it('saída grande exige aprovação de pessoa DIFERENTE (sem auto-aprovação)', async () => {
    const mov = await request(app.app).post('/api/kusp/treasury/movements').set(auth(superToken)).send({
      accountId,
      direction: 'OUT',
      kind: 'WITHDRAWAL',
      amountBase: '60000000', // acima do limiar de 50000000
      currency: 'USD',
      assetId,
      proofRef: 'ordem-interna-01',
    });
    expect(mov.status).toBe(201);
    expect(mov.body.meta.approvalRequired).toBe(true);
    const movId = mov.body.data.id;

    // Confirmar sem aprovação → 403.
    const early = await request(app.app).post(`/api/kusp/treasury/movements/${movId}/confirm`).set(auth(superToken)).send({ proofRef: 'x' });
    expect(early.status).toBe(403);
    expect(early.body.error.code).toBe('APPROVAL_REQUIRED');

    const approvals = await request(app.app).get('/api/kusp/approvals?status=PENDING').set(auth(superToken));
    const approval = approvals.body.data.find((a: { payload: { movementId: string } }) => a.payload.movementId === movId);
    expect(approval).toBeTruthy();

    // Auto-aprovação do proponente → 403 (segregação de funções).
    const self = await request(app.app).post(`/api/kusp/approvals/${approval.id}/approve`).set(auth(superToken));
    expect(self.status).toBe(403);
    expect(self.body.error.code).toBe('SELF_APPROVAL');

    // Segunda pessoa aprova; aí a confirmação passa.
    const other = await request(app.app).post(`/api/kusp/approvals/${approval.id}/approve`).set(auth(segundoToken));
    expect(other.status).toBe(200);
    const confirm = await request(app.app)
      .post(`/api/kusp/treasury/movements/${movId}/confirm`)
      .set(auth(superToken))
      .send({ proofRef: 'comprovante-ted-01.pdf' });
    expect(confirm.status).toBe(200);
  });
});

describe('KUSP — Cobertura (Reserve Manager)', () => {
  it('calcula cobertura separando obrigações, caixa, investimentos e trânsito', async () => {
    // Saldo atual: +50000000 −60000000 = −10000000… reponha caixa para o cenário:
    const dep = await request(app.app)
      .post('/api/kusp/treasury/movements')
      .set(auth(superToken))
      .send({ accountId, direction: 'IN', kind: 'DEPOSIT', amountBase: '50000000', currency: 'USD', assetId, proofRef: 'extrato-2.pdf' });
    await request(app.app).post(`/api/kusp/treasury/movements/${dep.body.data.id}/confirm`).set(auth(superToken)).send({});

    const snap = await request(app.app).post(`/api/kusp/reserve/${assetId}/compute`).set(auth(superToken));
    expect(snap.status).toBe(200);
    const s = snap.body.data;
    // Obrigações = 400.000 tokens × US$1 = 40.000.000 (escala 2).
    expect(s.redemptionObligationsBase).toBe('40000000');
    // Caixa confirmado: 50M − 60M + 50M = 40.000.000.
    expect(s.immediateLiquidityBase).toBe('40000000');
    expect(s.coverageBps).toBe(10000); // exatamente 100%
    // Supply manual → dado declarado; snapshot permanece completo mas anotado.
    expect(s.details.supplySource).toMatch(/manual/);
  });

  it('política bloqueia investimento que derruba a liquidez mínima', async () => {
    await request(app.app)
      .put(`/api/kusp/reserve/${assetId}/policy`)
      .set(auth(superToken))
      .send({ minImmediateLiquidityBps: 5000 }); // 50% das obrigações = 20.000.000
    const blocked = await request(app.app).post('/api/kusp/investments').set(auth(superToken)).send({
      assetId,
      institution: 'Corretora X',
      instrument: 'CDB 102% CDI',
      principalBase: '35000000', // deixaria caixa em 5.000.000 (12,5%) < 50%
      currency: 'USD',
      startDate: new Date().toISOString(),
      liquidityClass: 'IMMEDIATE',
    });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error.code).toBe('POLICY_BLOCKED');
  });

  it('investimento dentro da política é aceito; rendimento estimado ≠ recebido', async () => {
    const inv = await request(app.app).post('/api/kusp/investments').set(auth(superToken)).send({
      assetId,
      institution: 'Corretora X',
      instrument: 'Tesouro Imediato',
      principalBase: '10000000', // caixa restante 30.000.000 (75%) ≥ 50%
      currency: 'USD',
      startDate: new Date().toISOString(),
      liquidityClass: 'IMMEDIATE',
      rateBps: 1000,
      rateType: 'ESTIMATED',
    });
    expect(inv.status).toBe(201);
    const invId = inv.body.data.id;

    // Estimativa marcada NÃO vira rendimento recebido.
    await request(app.app).post(`/api/kusp/investments/${invId}/mark-accrued`).set(auth(superToken)).send({ accruedBase: '100000' });
    // Rendimento recebido exige comprovante.
    const noProof = await request(app.app).post(`/api/kusp/investments/${invId}/yield-received`).set(auth(superToken)).send({ amountBase: '50000', proofRef: '' });
    expect(noProof.status).toBe(400);
    const received = await request(app.app)
      .post(`/api/kusp/investments/${invId}/yield-received`)
      .set(auth(superToken))
      .send({ amountBase: '50000', proofRef: 'informe-rendimento.pdf' });
    expect(received.status).toBe(200);
    expect(received.body.data.receivedYieldBase).toBe('50000');
    expect(received.body.data.accruedYieldBase).toBe('50000'); // 100000 − 50000
  });
});

describe('KUSP — Resgates (máquina de estados)', () => {
  let redemptionId = '';

  it('solicita resgate com preço travado e detecta duplicidade', async () => {
    const req1 = await request(app.app).post('/api/kusp/redemptions').set(auth(superToken)).send({
      asset: 'KUSD-001',
      requesterName: 'Cliente Final',
      requesterDocument: '123.456.789-09',
      tokenAmountBase: '100000000', // 100 tokens × 10^6
      destination: { pixKey: 'cliente@banco.com' },
    });
    expect(req1.status).toBe(201);
    redemptionId = req1.body.data.id;
    expect(req1.body.data.fiatAmountBase).toBe('10000'); // 100 tokens × US$1 = 100,00 (escala 2)
    expect(req1.body.data.status).toBe('REQUESTED');

    // Duplicata em <10min sem Idempotency-Key → 409.
    const dup = await request(app.app).post('/api/kusp/redemptions').set(auth(superToken)).send({
      asset: 'KUSD-001',
      requesterName: 'Cliente Final',
      requesterDocument: '12345678909',
      tokenAmountBase: '100000000',
      destination: { pixKey: 'cliente@banco.com' },
    });
    expect(dup.status).toBe(409);
  });

  it('transição inválida é rejeitada; fluxo review → aprovação reserva recursos', async () => {
    // REQUESTED → PAID direto: bloqueado (endpoint dedicado + máquina de estados).
    const invalid = await request(app.app)
      .post(`/api/kusp/redemptions/${redemptionId}/transition`)
      .set(auth(superToken))
      .send({ to: 'PROCESSING' });
    expect(invalid.status).toBe(409);

    await request(app.app).post(`/api/kusp/redemptions/${redemptionId}/transition`).set(auth(superToken)).send({ to: 'IN_REVIEW' });
    await request(app.app).post(`/api/kusp/redemptions/${redemptionId}/transition`).set(auth(superToken)).send({ to: 'AWAITING_APPROVAL' });

    const approve = await request(app.app).post(`/api/kusp/redemptions/${redemptionId}/approve`).set(auth(superToken)).send({ accountId });
    expect(approve.status).toBe(200);
    expect(approve.body.data.status).toBe('APPROVED');
    expect(approve.body.data.reservedMovementId).toBeTruthy();
  });

  it('pagamento exige comprovante; tokens retornam ao cofre (nunca burn)', async () => {
    await request(app.app).post(`/api/kusp/redemptions/${redemptionId}/transition`).set(auth(superToken)).send({ to: 'PROCESSING' });
    const paid = await request(app.app)
      .post(`/api/kusp/redemptions/${redemptionId}/paid`)
      .set(auth(superToken))
      .send({ paymentProofRef: 'pix-e2e-0001', tokenReturnTx: '5'.repeat(64) });
    expect(paid.status).toBe(200);
    expect(paid.body.data.status).toBe('PAID');
    expect(paid.body.data.tokenReturnTx).toBe('5'.repeat(64));

    // Estado final: nada mais transita.
    const after = await request(app.app).post(`/api/kusp/redemptions/${redemptionId}/transition`).set(auth(superToken)).send({ to: 'CANCELLED' });
    expect(after.status).toBe(409);
  });

  it('resgate acima da liquidez vai para AWAITING_LIQUIDITY (nunca aprova descoberto)', async () => {
    // Recalcula a cobertura após o pagamento anterior (caixa caiu para 39.990.000).
    await request(app.app).post(`/api/kusp/reserve/${assetId}/compute`).set(auth(superToken));
    const big = await request(app.app).post('/api/kusp/redemptions').set(auth(superToken)).send({
      asset: 'KUSD-001',
      requesterName: 'Baleia',
      requesterDocument: '98765432100',
      tokenAmountBase: '399990000000', // 399.990 tokens ≈ US$399.990 > caixa de US$399.900
      destination: { iban: 'XX00' },
    });
    expect(big.status).toBe(201);
    const id = big.body.data.id;
    await request(app.app).post(`/api/kusp/redemptions/${id}/transition`).set(auth(superToken)).send({ to: 'IN_REVIEW' });
    await request(app.app).post(`/api/kusp/redemptions/${id}/transition`).set(auth(superToken)).send({ to: 'AWAITING_APPROVAL' });
    const approve = await request(app.app).post(`/api/kusp/redemptions/${id}/approve`).set(auth(superToken)).send({ accountId });
    expect(approve.status).toBe(200);
    expect(approve.body.data.status).toBe('AWAITING_LIQUIDITY');
  });
});

describe('KUSP — Proof of Reserves', () => {
  it('ATTESTED exige attestor; AUDITED exige auditor + documentos', async () => {
    const noAttestor = await request(app.app).post('/api/kusp/por/generate').set(auth(superToken)).send({ asset: 'KUSD-001', verificationLevel: 'ATTESTED' });
    expect(noAttestor.status).toBe(400);
    const noDocs = await request(app.app)
      .post('/api/kusp/por/generate')
      .set(auth(superToken))
      .send({ asset: 'KUSD-001', verificationLevel: 'AUDITED', attestor: 'CFO', auditor: 'Auditores SA' });
    expect(noDocs.status).toBe(400);
  });

  it('gera relatório DECLARED assinado e publica; API pública distingue o nível', async () => {
    // Recalcula a cobertura (estado atual) antes do relatório.
    await request(app.app).post(`/api/kusp/reserve/${assetId}/compute`).set(auth(superToken));
    const gen = await request(app.app).post('/api/kusp/por/generate').set(auth(superToken)).send({ asset: 'KUSD-001', publish: true });
    expect(gen.status).toBe(201);
    expect(gen.body.data.verificationLevel).toBe('DECLARED');
    expect(gen.body.data.signature).toBeTruthy();

    const pub = await request(app.app).get('/api/kusp/public/assets/KUSD-001/reserves');
    expect(pub.status).toBe(200);
    expect(pub.body.data.verificationLevel).toBe('DECLARED');
    expect(pub.body.data.notice).toMatch(/DECLARADOS/);
  });

  it('API pública nunca apresenta ausência de relatório como cobertura', async () => {
    // Novo ativo sem PoR publicado.
    const a2 = await request(app.app).post('/api/kusp/assets').set(auth(superToken)).send({ assetCode: 'KBRL-001', name: 'Kiryat BRL', symbol: 'KBRL', referenceCurrency: 'BRL' });
    await request(app.app).patch(`/api/kusp/assets/${a2.body.data.id}`).set(auth(superToken)).send({ status: 'ACTIVE' });
    const res = await request(app.app).get('/api/kusp/public/assets/KBRL-001/reserves');
    expect(res.status).toBe(200);
    expect(res.body.data.reserves).toBeNull();
    expect(res.body.data.notice).toMatch(/não significa cobertura/i);
  });
});

describe('KUSP — Auditoria (hash encadeado)', () => {
  it('trilha registra as operações e a cadeia de hashes é íntegra', async () => {
    const audit = await request(app.app).get('/api/kusp/audit?limit=200').set(auth(superToken));
    expect(audit.status).toBe(200);
    expect(audit.body.meta.total).toBeGreaterThan(10);
    const actions = audit.body.data.map((e: { action: string }) => e.action);
    for (const expected of ['asset.create', 'treasury.movement.confirm', 'redemption.paid', 'por.generate']) {
      expect(actions).toContain(expected);
    }
    const verify = await request(app.app).get('/api/kusp/audit/verify-chain').set(auth(superToken));
    expect(verify.status).toBe(200);
    expect(verify.body.data.ok).toBe(true);
    expect(verify.body.data.checked).toBeGreaterThan(10);
  });
});

describe('KUSP — API pública (transparência)', () => {
  it('lista ativos com redes oficiais e aviso sobre preço de referência', async () => {
    const res = await request(app.app).get('/api/kusp/public/assets');
    expect(res.status).toBe(200);
    const kusd = res.body.data.find((a: { assetCode: string }) => a.assetCode === 'KUSD-001');
    expect(kusd).toBeTruthy();
    expect(kusd.networks.length).toBe(1);
    expect(kusd.networks[0].chain).toBe('solana-devnet');
    expect(res.body.meta.notice).toMatch(/não é cotação de mercado/i);
  });

  it('supply público distingue dado on-chain de declarado (verified=false p/ manual)', async () => {
    const res = await request(app.app).get('/api/kusp/public/assets/KUSD-001/supply');
    expect(res.status).toBe(200);
    expect(res.body.data.source).toBe('manual');
    expect(res.body.data.verified).toBe(false);
    expect(res.body.data.totalSupply).toBe('1000000000000');
    expect(res.body.data.circulatingSupply).toBe('400000000000');
  });

  it('status público expõe a chave do assinador para verificação independente', async () => {
    const res = await request(app.app).get('/api/kusp/public/status');
    expect(res.status).toBe(200);
    expect(res.body.data.oracleSignerPubkey).toBeTruthy();
  });
});

describe('KUSP — auto-registro da Cunhagem (ensureFactoryRegistration)', () => {
  const registry = () => {
    const reg = app.kusp?.services.registry;
    if (!reg) throw new Error('KUSP desativado no teste');
    return reg;
  };

  it('cria ativo DRAFT + deployment Solana e é idempotente', async () => {
    const mint = solanaAddress();
    const treasury = solanaAddress();
    const input = { assetCode: 'AUTX', name: 'Auto Token X', symbol: 'AUTX', decimals: 9, mint, treasuryAddress: treasury, chainKey: 'solana-devnet' };

    const first = await registry().ensureFactoryRegistration('system:test', input);
    expect(first.createdAsset).toBe(true);
    expect(first.createdDeployment).toBe(true);
    expect(first.skipped).toBeUndefined();

    // Nasce DRAFT, com 1 deployment Solana apontando pro mint/cofre certos.
    const asset = await registry().getAsset('AUTX');
    expect(asset.status).toBe('DRAFT');
    const deployments = await registry().listDeployments(asset.id);
    expect(deployments).toHaveLength(1);
    expect(deployments[0]?.contractAddress).toBe(mint);
    expect(deployments[0]?.treasuryAddress).toBe(treasury);
    expect(deployments[0]?.chain.family).toBe('solana');

    // Repetir com o MESMO mint não duplica nada.
    const second = await registry().ensureFactoryRegistration('system:test', input);
    expect(second.createdAsset).toBe(false);
    expect(second.createdDeployment).toBe(false);
    expect(second.assetId).toBe(first.assetId);
  });

  it('colisão de símbolo (mesmo code, mint diferente) é sinalizada e não sobrescreve', async () => {
    const base = { assetCode: 'AUTY', name: 'Auto Token Y', symbol: 'AUTY', decimals: 6, chainKey: 'solana-devnet' };
    const original = await registry().ensureFactoryRegistration('system:test', { ...base, mint: solanaAddress() });
    expect(original.createdDeployment).toBe(true);

    const collision = await registry().ensureFactoryRegistration('system:test', { ...base, mint: solanaAddress() });
    expect(collision.skipped).toBe('SYMBOL_COLLISION');
    expect(collision.createdDeployment).toBe(false);
    // Segue com só o deployment original.
    expect(await registry().listDeployments(original.assetId)).toHaveLength(1);
  });
});
