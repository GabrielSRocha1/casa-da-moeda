import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import type { HttpRequest, HttpResponse, Transport } from '../src/transport/http.ts';
import { AccountService, BinanceAccount, KrakenAccount, OkxAccount, evaluatePermissions, type PermissionAudit } from '../src/market/accounts.ts';
import { evaluateMarketAlerts, validateMarketRule, MarketMonitor, type MarketAlertRule, type PriceSample } from '../src/market/index.ts';
import { build, NOW } from './market-fixture.ts';
import { parsePair } from '../src/market/service.ts';

class Rec implements Transport {
  calls: HttpRequest[] = [];
  readonly h: (r: HttpRequest) => { status?: number; json: unknown };
  constructor(h: (r: HttpRequest) => { status?: number; json: unknown }) { this.h = h; }
  async send(r: HttpRequest): Promise<HttpResponse> { this.calls.push(r); const o = this.h(r); return { status: o.status ?? 200, headers: {}, body: JSON.stringify(o.json) }; }
}
const SECRET = 'S3CRET-DO-NOT-LEAK-0123456789';
const KEY = 'AKIA-KEY-ABCDEFGH';
const creds = { keyId: KEY, secret: SECRET };
const audit = (o: Partial<PermissionAudit>): PermissionAudit => ({ venue: 'x', verified: true, read: true, trade: false, withdraw: false, transfer: false, ipRestricted: true, detail: [], ...o });

describe('Contas autorizadas — política de permissões', () => {
  it('aceita somente-leitura verificada', () => assert.equal(evaluatePermissions(audit({})).allowed, true));
  it('recusa saque e transferência, mesmo com allowTrading/acceptUnverified', () => {
    for (const a of [audit({ withdraw: true }), audit({ transfer: true })]) {
      const v = evaluatePermissions(a, { allowTrading: true, acceptUnverified: true });
      assert.equal(v.allowed, false);
      assert.match(v.reasons.join(' '), /SAQUE|transfer/i);
    }
  });
  it('recusa negociação por padrão', () => { assert.equal(evaluatePermissions(audit({ trade: true })).allowed, false); assert.equal(evaluatePermissions(audit({ trade: true }), { allowTrading: true }).allowed, true); });
  it('permissões não verificáveis exigem aceite explícito', () => {
    const u = audit({ verified: false, read: null, trade: null, withdraw: null, transfer: null });
    assert.equal(evaluatePermissions(u).allowed, false);
    assert.equal(evaluatePermissions(u, { acceptUnverified: true }).allowed, true);
  });
  it('permissões ausentes na resposta (null) não são tratadas como "seguro"', () => assert.equal(evaluatePermissions(audit({ withdraw: null })).allowed, false));
});

describe('Contas autorizadas — Binance', () => {
  const restr = (o: Record<string, unknown>) => ({ ipRestrict: true, enableReading: true, enableWithdrawals: false, enableInternalTransfer: false, permitsUniversalTransfer: false, enableSpotAndMarginTrading: false, enableFutures: false, enableMargin: false, ...o });
  const mk = (r: Record<string, unknown>) => new Rec((q) => q.url.includes('apiRestrictions') ? { json: r } : { json: { balances: [{ asset: 'BTC', free: '0.5', locked: '0.1' }, { asset: 'ETH', free: '0', locked: '0' }] } });
  it('assina com HMAC-SHA256 em query e envia a chave só em cabeçalho; segredo nunca na URL', async () => {
    const t = mk(restr({}));
    const acc = new BinanceAccount({ transport: t, credentials: creds, now: () => NOW });
    const a = await acc.audit();
    assert.equal(a.withdraw, false); assert.equal(a.read, true); assert.equal(a.trade, false);
    const c = t.calls[0]!;
    assert.equal(c.method, 'GET');
    assert.equal(c.headers['X-MBX-APIKEY'], KEY);
    const u = new URL(c.url);
    const sig = u.searchParams.get('signature')!;
    u.searchParams.delete('signature');
    assert.equal(sig, createHmac('sha256', SECRET).update(u.searchParams.toString()).digest('hex'));
    assert.ok(!c.url.includes(SECRET) && !c.url.includes(KEY));
  });
  it('saldos: só ativos com saldo; recusa a chave com saque ANTES de ler saldos', async () => {
    const ok = new AccountService({ sources: [new BinanceAccount({ transport: mk(restr({})), credentials: creds })] });
    const b = await ok.balances('binance');
    assert.equal(b.domain, 'account'); assert.equal(b.state, 'ok');
    assert.deepEqual(b.data!.balances.map((x) => x.asset), ['BTC']);
    const t = mk(restr({ enableWithdrawals: true }));
    const bad = new AccountService({ sources: [new BinanceAccount({ transport: t, credentials: creds })] });
    const r = await bad.balances('binance');
    assert.equal(r.state, 'unavailable'); assert.equal(r.data, null);
    assert.match(r.reason!, /SAQUE/);
    assert.ok(t.calls.every((c) => !c.url.includes('/api/v3/account')), 'saldo não deve ser consultado');
  });
  it('toJSON/String/erros não vazam credenciais', async () => {
    const acc = new BinanceAccount({ transport: new Rec(() => ({ status: 401, json: { msg: `bad key ${KEY}` } })), credentials: creds });
    assert.ok(!JSON.stringify(acc).includes(SECRET)); assert.ok(!JSON.stringify(acc).includes(KEY));
    const svc = new AccountService({ sources: [acc] });
    const r = await svc.permissions('binance');
    assert.equal(r.state, 'error');
    assert.ok(!JSON.stringify(r).includes(SECRET)); assert.ok(!JSON.stringify(r).includes(KEY));
  });
  it('credenciais incompletas são recusadas', () => { assert.throws(() => new BinanceAccount({ transport: mk({}), credentials: { keyId: '', secret: '' } })); assert.throws(() => new OkxAccount({ transport: mk({}), credentials: creds })); });
});

describe('Contas autorizadas — Kraken e OKX', () => {
  it('Kraken: permissões não verificáveis → bloqueado sem aceite; assinatura HMAC-SHA512 em cabeçalho', async () => {
    const secretB64 = Buffer.from('kraken-secret').toString('base64');
    const t = new Rec(() => ({ json: { error: [], result: { XXBT: '1.25', ZUSD: '0' } } }));
    const mk = (policy = {}) => new AccountService({ sources: [new KrakenAccount({ transport: t, credentials: { keyId: 'K', secret: secretB64 }, now: () => NOW })], policy });
    const blocked = await mk().balances('kraken');
    assert.equal(blocked.state, 'unavailable'); assert.equal(t.calls.length, 0);
    const ok = await mk({ acceptUnverified: true }).balances('kraken');
    assert.equal(ok.state, 'ok');
    assert.deepEqual(ok.data!.balances.map((b) => b.asset), ['XXBT']);
    const c = t.calls[0]!;
    assert.equal(c.method, 'POST'); assert.ok(c.headers['API-Sign']); assert.equal(c.headers['API-Key'], 'K');
    assert.ok(!c.url.includes('nonce') && !c.url.includes(secretB64));
  });
  it('OKX: perm com withdraw é recusada; read_only aceita', async () => {
    const h = (perm: string) => new Rec((r) => r.url.includes('account/config') ? { json: { code: '0', data: [{ perm }] } } : { json: { code: '0', data: [{ details: [{ ccy: 'USDT', availBal: '100', frozenBal: '5' }] }] } });
    const c = { keyId: 'k', secret: SECRET, passphrase: 'pp' };
    const bad = await new AccountService({ sources: [new OkxAccount({ transport: h('read_only,withdraw'), credentials: c })] }).balances('okx');
    assert.equal(bad.state, 'unavailable');
    const t = h('read_only');
    const ok = await new AccountService({ sources: [new OkxAccount({ transport: t, credentials: c })] }).balances('okx');
    assert.equal(ok.state, 'ok'); assert.equal(ok.data!.balances[0]!.locked, '5');
    assert.ok(t.calls.every((x) => x.method === 'GET' && !x.url.includes(SECRET)));
    assert.equal(t.calls[0]!.headers['OK-ACCESS-PASSPHRASE'], 'pp');
  });
});

const S = (t: number, price: string, source = '*', pair = 'BTC/USDT'): PriceSample => ({ t, pair, source, price });
describe('Alertas de variação de mercado', () => {
  const rule = (o: Partial<MarketAlertRule>): MarketAlertRule => ({ id: 'r1', kind: 'change', pair: 'BTC/USDT', pct: 2, windowSec: 3600, ...o });
  it('change: dispara na janela, respeita direção e usa id determinístico', () => {
    const ss = [S(NOW - 3600_000, '100'), S(NOW - 1800_000, '101'), S(NOW, '103')];
    const e = evaluateMarketAlerts({ rules: [rule({})], samples: ss, now: NOW });
    assert.equal(e.length, 1); assert.equal(e[0]!.evidence.changePct, 3);
    assert.equal(evaluateMarketAlerts({ rules: [rule({ direction: 'down' })], samples: ss, now: NOW }).length, 0);
    assert.equal(e[0]!.id, evaluateMarketAlerts({ rules: [rule({})], samples: ss, now: NOW })[0]!.id);
    assert.equal(evaluateMarketAlerts({ rules: [rule({ pct: 5 })], samples: ss, now: NOW }).length, 0);
  });
  it('change: histórico curto demais não dispara', () => assert.equal(evaluateMarketAlerts({ rules: [rule({})], samples: [S(NOW - 60_000, '100'), S(NOW, '110')], now: NOW }).length, 0));
  it('threshold: só no cruzamento', () => {
    const r: MarketAlertRule = { id: 't', kind: 'threshold', pair: 'BTC/USDT', op: 'above', price: '100' };
    assert.equal(evaluateMarketAlerts({ rules: [r], samples: [S(1, '99'), S(2, '101')], now: NOW }).length, 1);
    assert.equal(evaluateMarketAlerts({ rules: [r], samples: [S(1, '101'), S(2, '102')], now: NOW }).length, 0);
    assert.equal(evaluateMarketAlerts({ rules: [{ ...r, op: 'below' }], samples: [S(1, '101'), S(2, '99')], now: NOW }).length, 1);
  });
  it('divergence e anomaly usam a validação', () => {
    const v = [{ pair: 'BTC/USDT', spreadAcrossPct: 4.2, status: 'divergent', checks: [{ source: 'okx', flag: 'outlier' as const, severity: 'critical' as const, detail: '5% de desvio' }, { source: 'kraken', flag: 'no-timestamp' as const, severity: 'info' as const, detail: 'x' }] }];
    assert.equal(evaluateMarketAlerts({ rules: [{ id: 'd', kind: 'divergence', pair: 'BTC/USDT', pct: 2 }], samples: [], validations: v, now: NOW }).length, 1);
    assert.equal(evaluateMarketAlerts({ rules: [{ id: 'd', kind: 'divergence', pair: 'BTC/USDT', pct: 5 }], samples: [], validations: v, now: NOW }).length, 0);
    const a = evaluateMarketAlerts({ rules: [{ id: 'a', kind: 'anomaly', pair: 'BTC/USDT' }], samples: [], validations: v, now: NOW });
    assert.equal(a.length, 1); assert.equal(a[0]!.source, 'okx');
    assert.match(a[0]!.note, /não indica oportunidade/);
  });
  it('regras inválidas e desativadas', () => {
    assert.throws(() => validateMarketRule({ id: 'x y', kind: 'change', pair: 'BTC/USDT', pct: 1 }));
    assert.throws(() => validateMarketRule({ id: 'x', kind: 'change', pair: 'BTCUSDT', pct: 1 }));
    assert.throws(() => validateMarketRule({ id: 'x', kind: 'threshold', pair: 'BTC/USDT', op: 'above', price: 'abc' }));
    assert.equal(evaluateMarketAlerts({ rules: [rule({ enabled: false })], samples: [S(NOW - 3600_000, '1'), S(NOW, '9')], now: NOW }).length, 0);
  });
  it('MarketMonitor: amostra, deduplica eventos e isola falha do sink', async () => {
    let t = NOW;
    const { svc } = build({}, { now: () => t });
    const hits: string[] = [];
    const m = new MarketMonitor({ service: svc, pairs: [parsePair('BTC', 'USDT')], rules: [{ id: 'th', kind: 'threshold', pair: 'BTC/USDT', op: 'above', price: '97003', source: 'binance' }, { id: 'dv', kind: 'divergence', pair: 'BTC/USDT', pct: 0.001 }], now: () => t, sink: { notify(e) { hits.push(e.id); throw new Error('sink fora do ar'); } } });
    await m.tick(); t += 60_000; await m.tick(); t += 60_000;
    const st = m.status();
    assert.equal(st.run.runs, 2); assert.ok(st.samples >= 6); assert.equal(st.run.lastError, null);
    assert.equal(new Set(hits).size, hits.length, 'sem eventos repetidos');
    assert.ok(st.events.some((e) => e.kind === 'divergence'));
    assert.ok(hits.length >= 1);
  });
});
