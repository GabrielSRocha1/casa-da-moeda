import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { amountFromRaw, ChainIntelError, type Transfer } from '../src/index.ts';
import { PortfolioService, PortfolioMonitor, MemoryWatchStore, FileWatchStore, looksLikeSecret, priceConfidence, chainConfidence, combine, toLite, variation, series, evaluate, validateRule, type AlertRule, type SnapshotLite, type FxSource } from '../src/portfolio/index.ts';
import * as D from '../src/util/decimal.ts';
import { ADDR, ADDR2, ETH, SOL, TOKEN, TXH, stub } from './scan-fixture.ts';
import type { PriceSource } from '../src/scan/types.ts';

const T0 = Date.parse('2026-12-14T12:00:00Z');
const prices = (asOf = new Date(T0).toISOString(), extra: Record<string, string> = {}): PriceSource => ({ id: 'px-test', async usd(n, id) { const k = `${n}|${id ?? 'native'}`; const m: Record<string, string> = { [`${ETH}|native`]: '2000', [`${ETH}|${TOKEN}`]: '1', ...extra }; return m[k] ? { usd: m[k], asOf } : null; } });
const fx: FxSource = { id: 'fx-test', async rate(q) { return q === 'BRL' ? { rate: '5.5', asOf: new Date(T0).toISOString() } : null; } };
const mk = (o: Parameters<typeof stub>[0] = {}, extra: Partial<ConstructorParameters<typeof PortfolioService>[0]> = {}) => {
  const s = stub(o);
  let now = T0;
  const svc = new PortfolioService({ backend: s.backend, prices: prices(), fx, now: () => now, ...extra });
  return { ...s, svc, clock: { set: (t: number) => { now = t; }, adv: (ms: number) => { now += ms; } } };
};

test('decimal: aritmética exata, arredondamento e validação', () => {
  const a = D.parse('0.1'), b = D.parse('0.2');
  assert.equal(D.fmt(D.add(a, b), 1), '0.3');
  assert.equal(D.fmt(D.mul(D.parse('2.5'), D.parse('2000')), 2), '5000.00');
  assert.equal(D.fmt(D.sub(D.parse('1'), D.parse('1.5')), 2), '-0.50');
  assert.equal(D.fmt(D.parse('1.005'), 2), '1.01');
  assert.equal(D.fmt(D.parse('-0.001'), 2), '0.00');
  assert.equal(D.cmp(D.parse('1.10'), D.parse('1.1')), 0);
  assert.equal(D.pct(D.parse('50'), D.parse('200')), 25);
  assert.equal(D.pct(D.parse('-1'), D.parse('3')), -33.33);
  assert.equal(D.pct(D.parse('1'), D.ZERO), null);
  assert.throws(() => D.parse('1e5'));
  assert.throws(() => D.parse('abc'));
  assert.equal(D.isDec('12.5'), true);
  assert.equal(D.isDec('NaN'), false);
});

test('segredos: seed phrase e chave privada são detectadas; endereços e hashes não', () => {
  assert.equal(looksLikeSecret('abandon ability able about above absent absorb abstract absurd abuse access accident'), true);
  assert.equal(looksLikeSecret('a'.repeat(0) + 'ab'.repeat(32)), true); // 64 hex sem 0x
  assert.equal(looksLikeSecret('5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ'), true); // WIF de exemplo público
  assert.equal(looksLikeSecret(ADDR), false);
  assert.equal(looksLikeSecret(TXH), false); // 0x + 64 hex = hash de transação
  assert.equal(looksLikeSecret('DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy'), false); // endereço Solana
  assert.equal(looksLikeSecret('minha carteira principal'), false);
});

test('snapshot: totais exatos, distribuições e proveniência', async () => {
  const { svc } = mk();
  const s = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(s.totals.value?.usd, '5002.00');
  assert.equal(s.totals.origin, 'estimated');
  assert.match(s.totals.basis ?? '', /quantidade on-chain × preço/);
  const e = s.entries[0]!;
  assert.equal(e.wallet.origin, 'onchain');
  assert.equal(e.wallet.source, `rpc:${ETH}`);
  assert.equal(e.readAt, new Date(T0).toISOString());
  assert.deepEqual(e.holdings.map((h) => h.symbol).sort(), ['ETH', 'USDT']);
  assert.equal(s.byNetwork.value?.length, 1);
  assert.equal(s.byNetwork.value?.[0]?.sharePct, 100);
  assert.deepEqual(s.byAsset.value?.map((x) => x.key), [`${ETH}|native`, `${ETH}|${TOKEN}`]);
  assert.equal(s.byAsset.value?.[0]?.sharePct, 99.96);
  assert.ok(s.notices.some((n) => /NÃO significa controlar/.test(n)));
  assert.ok(s.notices.some((n) => /não são saldos em tempo real/.test(n.replace('Não são', 'não são')) || /Não são saldos em tempo real/.test(n)));
});

test('confiabilidade: fixture nunca é "high"; razões explicam; preço velho vira low', async () => {
  const { svc } = mk();
  const s = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(s.entries[0]!.wallet.confidence.level, 'low');
  assert.ok(s.entries[0]!.wallet.confidence.reasons.some((r) => /simuladas/.test(r)));
  assert.equal(s.totals.confidence.level, 'low');
  assert.equal(chainConfidence({ status: 'ready', verification: 'live' }).level, 'high');
  assert.equal(chainConfidence({ status: 'ready', verification: 'live', listing: 'explicit-only' }).level, 'medium');
  assert.equal(chainConfidence({ status: 'identity-unchecked', verification: 'live' }).level, 'medium');
  assert.equal(priceConfidence(T0 - 60_000, T0, 900_000).level, 'medium');
  assert.equal(priceConfidence(T0 - 3_600_000, T0, 900_000).level, 'low');
  assert.equal(priceConfidence(null, T0, 900_000).level, 'low');
  assert.equal(combine([], []).level, 'none');
  assert.equal(combine([{ level: 'high', reasons: [] }], [], 'medium').level, 'medium');
});

test('fiat: BRL com câmbio; sem câmbio mostra USD com nota; código inválido é rejeitado', async () => {
  const { svc } = mk();
  const a = await svc.snapshot([{ network: ETH, address: ADDR }], { fiat: 'brl' });
  assert.equal(a.fiat.applied, 'BRL');
  assert.equal(a.totals.value?.fiat?.value, '27511.00');
  assert.equal(a.fiat.source, 'fx-test');
  const b = await svc.snapshot([{ network: ETH, address: ADDR }], { fiat: 'EUR' });
  assert.equal(b.fiat.applied, 'USD');
  assert.match(b.fiat.note ?? '', /indisponível|não tem cotação/);
  assert.equal(b.totals.value?.fiat, null);
  const noFx = mk({}, { fx: undefined });
  const c = await noFx.svc.snapshot([{ network: ETH, address: ADDR }], { fiat: 'BRL' });
  assert.match(c.fiat.note ?? '', /nenhuma fonte de câmbio/);
  await assert.rejects(() => svc.snapshot([{ network: ETH, address: ADDR }], { fiat: 'REAL' }), (e: ChainIntelError) => e.code === 'invalid_input');
});

test('sem fonte de preços: quantidades sim, valor indisponível (nada inventado)', async () => {
  const { svc } = mk({}, { prices: undefined });
  const s = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(s.totals.origin, 'unavailable');
  assert.equal(s.totals.value, null);
  assert.equal(s.byAsset.origin, 'unavailable');
  assert.equal(s.entries[0]!.holdings.length, 2);
  assert.ok(s.notices.some((n) => /Nenhuma fonte de preços/.test(n)));
});

test('ativos sem preço ficam fora dos totais e são listados', async () => {
  const { svc } = mk({}, { prices: { id: 'px-partial', async usd(n, id) { return id === null ? { usd: '2000', asOf: new Date(T0).toISOString() } : null; } } });
  const s = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(s.totals.value?.usd, '5000.00');
  assert.equal(s.coverage.priced, 1);
  assert.equal(s.coverage.unpriced.length, 1);
  assert.equal(s.coverage.unpriced[0]!.id, TOKEN);
  assert.equal(s.byAsset.value?.length, 1);
});

test('símbolo falso não funde ativos: agrupamento por (rede, id)', async () => {
  const { backend, d } = stub();
  const fake = '0x' + '12'.repeat(20);
  const svc = new PortfolioService({ backend: { ...backend, async getTokenBalances(n, a) { return { items: [{ network: n, address: a, asset: { kind: 'token', id: TOKEN, symbol: 'USDT', decimals: 6, standard: 'erc20' }, amount: amountFromRaw('1000000', 6), atBlock: null, native: {} }, { network: n, address: a, asset: { kind: 'token', id: backend.normalizeAddress(ETH, fake).canonical, symbol: 'USDT', decimals: 6, standard: 'erc20' }, amount: amountFromRaw('9000000', 6), atBlock: null, native: {} }], nextCursor: null, warnings: [] }; } }, prices: prices(undefined, { [`${ETH}|${backend.normalizeAddress(ETH, fake).canonical}`]: '0.5' }), now: () => T0 });
  void d;
  const s = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(s.byAsset.value?.filter((x) => x.label.startsWith('USDT')).length, 2);
  assert.equal(s.totals.value?.usd, '5005.50');
});

test('falha parcial é isolada por endereço; rede não habilitada e desconhecida', async () => {
  const { svc } = mk();
  const s = await svc.snapshot([{ network: ETH, address: ADDR }, { network: SOL, address: 'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy' }]);
  assert.equal(s.coverage.entriesOk, 1);
  assert.equal(s.coverage.entriesFailed, 1);
  const sol = s.entries.find((e) => e.network === SOL)!;
  assert.equal(sol.wallet.origin, 'unavailable');
  assert.match(sol.wallet.reason ?? '', /falha ao ler/);
  assert.equal(s.totals.value?.usd, '5002.00');
  const off = await svc.snapshot([{ network: 'bitcoin', address: '1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2' }]).catch((e) => e);
  const e0 = off instanceof Error ? null : off.entries[0];
  if (e0) { assert.equal(e0.wallet.origin, 'unavailable'); assert.match(e0.wallet.reason ?? '', /não habilitada/); }
});

test('rede com tokenBalances parcial: lista só os tokens informados e diz isso', async () => {
  const { svc, d } = mk({ ethCaps: { tokenBalances: { level: 'partial', reason: 'only explicit token list', requires: 'token indexer' } } });
  const a = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(d.calls.getTokenBalances ?? 0, 0);
  assert.equal(a.entries[0]!.tokens.value?.listing, 'explicit-only');
  assert.equal(a.entries[0]!.holdings.length, 1);
  assert.ok(a.notices.some((n) => /só é possível listar os tokens informados/.test(n)));
  const b = await svc.snapshot([{ network: ETH, address: ADDR, tokens: [TOKEN] }], { refresh: true });
  assert.equal(d.calls.getTokenBalances, 1);
  assert.equal(b.entries[0]!.holdings.length, 2);
  assert.ok(b.entries[0]!.tokens.confidence.reasons.some((r) => /limitada aos tokens informados/.test(r)));
});

test('tokenBalances não suportado: nativo aparece, tokens indisponíveis com motivo', async () => {
  const { svc } = mk({ ethCaps: { tokenBalances: { level: 'unsupported', reason: 'no token support', requires: 'indexer' } } });
  const s = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(s.entries[0]!.tokens.origin, 'unavailable');
  assert.match(s.entries[0]!.tokens.reason ?? '', /no token support/);
  assert.equal(s.entries[0]!.holdings.length, 1);
});

test('entrada: dedupe, limites, segredo e endereço inválido', async () => {
  const { svc } = mk();
  const s = await svc.snapshot([{ network: ETH, address: ADDR }, { network: ETH, address: ADDR.toLowerCase() }]);
  assert.equal(s.entries.length, 1);
  await assert.rejects(() => svc.snapshot([]), (e: ChainIntelError) => e.code === 'invalid_input');
  await assert.rejects(() => svc.snapshot(Array.from({ length: 21 }, (_, i) => ({ network: ETH, address: '0x' + i.toString(16).padStart(40, '0') }))), /at most 20/);
  await assert.rejects(() => svc.snapshot([{ network: ETH, address: 'abandon ability able about above absent absorb abstract absurd abuse access accident' }]), (e: ChainIntelError) => e.code === 'invalid_input' && /seed phrase|chave privada/.test(e.message) && !/abandon/.test(e.message));
  await assert.rejects(() => svc.snapshot([{ network: ETH, address: 'ab'.repeat(32) }]), /ENDEREÇOS PÚBLICOS/);
  await assert.rejects(() => svc.snapshot([{ network: ETH, address: 'zzz' }]), (e: ChainIntelError) => e.code === 'invalid_address');
  assert.throws(() => svc.parseItems('ethereum'), /network:address/);
  assert.deepEqual(svc.parseItems(`ethereum:${ADDR}:${TOKEN}+${ADDR2}`)[0]?.tokens, [TOKEN, ADDR2]);
});

test('cache curto: idade informada; refresh força nova leitura', async () => {
  const { svc, d, clock } = mk();
  const a = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(a.freshness.cached, false);
  clock.adv(5000);
  const b = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(b.freshness.cached, true);
  assert.equal(b.freshness.ageMs, 5000);
  assert.equal(d.calls.getWallet, 1);
  const c = await svc.snapshot([{ network: ETH, address: ADDR }], { refresh: true });
  assert.equal(c.freshness.cached, false);
  assert.equal(d.calls.getWallet, 2);
  clock.adv(60_000);
  const e = await svc.snapshot([{ network: ETH, address: ADDR }]);
  assert.equal(e.freshness.cached, false);
});

test('movimentações: direção in/out, parcialidade por rede e falha isolada', async () => {
  const { svc } = mk();
  const r = await svc.movements([{ network: ETH, address: ADDR }, { network: ETH, address: ADDR2 }, { network: SOL, address: 'DRpbCBMxVnDK7maPM5tGv6MvB3v1sRMC86PZ8okm21hy' }]);
  const byAddr = Object.fromEntries(r.items.map((m) => [m.address, m.direction]));
  assert.equal(byAddr[ADDR], 'out');
  assert.equal(byAddr[ADDR2], 'in');
  assert.equal(r.items[0]!.symbol, 'USDT');
  assert.equal(r.items[0]!.amount, '1.5');
  const sol = r.perAddress.find((p) => p.key.startsWith(SOL))!;
  assert.equal(sol.state, 'unavailable');
  assert.ok(r.perAddress.filter((p) => p.state !== 'unavailable').length === 2);
});

test('transações: lista mesclada e histórico não suportado vira indisponível com requisito', async () => {
  const a = mk();
  const r = await a.svc.transactions([{ network: ETH, address: ADDR }], { limit: 4 });
  assert.equal(r.items.length, 4);
  assert.equal(r.perAddress[0]!.state, 'partial');
  const b = mk({ ethCaps: { history: { level: 'unsupported', reason: 'no history provider', requires: 'history provider' } } });
  const u = await b.svc.transactions([{ network: ETH, address: ADDR }]);
  assert.equal(u.items.length, 0);
  assert.match(u.perAddress[0]!.reason ?? '', /history provider/);
});

const lite = (t: number, rows: [string, string, string | null][], complete = true): SnapshotLite => {
  const holdings = rows.map(([asset, qty, price]) => ({ key: `ethereum|0xA|${asset}`, assetKey: `ethereum|${asset}`, network: 'ethereum', address: '0xA', symbol: asset.toUpperCase(), qty, priceUsd: price }));
  let tot = D.ZERO; for (const h of holdings) if (h.priceUsd) tot = D.add(tot, D.mul(D.parse(h.qty), D.parse(h.priceUsd)));
  return { t, holdings, totalUsd: D.fmt(tot, 2), complete };
};
test('variação: efeito-preço + efeito-saldo + não atribuído fecham exatamente', () => {
  const a = lite(1, [['native', '1', '1000'], ['usdc', '100', '1']]);
  const b = lite(2, [['native', '1.5', '1200'], ['usdc', '100', '1'], ['dai', '50', '1']]);
  const v = variation(a, b);
  assert.equal(v.absoluteUsd, '850.00');
  assert.equal(v.priceEffectUsd, '300.00');
  assert.equal(v.balanceEffectUsd, '550.00');
  assert.equal(v.unattributedUsd, '0.00');
  assert.equal(D.fmt(D.add(D.add(D.parse(v.priceEffectUsd), D.parse(v.balanceEffectUsd)), D.parse(v.unattributedUsd)), 2), v.absoluteUsd);
  assert.equal(v.pct, 77.27);
  assert.equal(v.comparable, true);
  const c = lite(3, [['native', '1', '1200'], ['usdc', '100', null]]);
  const w = variation(b, c);
  assert.ok(w.unattributedUsd !== '0.00' || w.comparable === false);
  assert.equal(w.comparable, false);
  assert.ok(w.notes.length > 0);
  assert.equal(variation(lite(1, [['native', '0', '1000']]), lite(2, [['native', '0', '1000']])).pct, null);
  assert.deepEqual(series([b, { ...a, complete: false }, a]).map((x) => x.t), [1, 2]);
});

const rules = (...r: AlertRule[]) => r;
test('alertas: movimentação, saldo (cruzamento), novo ativo, variação; ids determinísticos', () => {
  const prev = lite(1, [['native', '1', '1000']]);
  const curr = lite(2, [['native', '0.2', '1000'], ['dai', '5', '1']]);
  const mv = [{ network: 'ethereum', address: '0xA', txHash: '0xh', index: '0', time: null, block: '1', direction: 'out' as const, kind: 'native' as const, assetId: null, symbol: 'ETH', amount: '0.8', counterparty: '0xB' }];
  const base = { prev, curr, movements: mv };
  const ev = evaluate({ ...base, rules: rules({ id: 'm1', kind: 'movement', direction: 'out', threshold: '0.5' }, { id: 'm2', kind: 'movement', direction: 'in' }, { id: 'b1', kind: 'balance', asset: 'ethereum|native', op: 'below', threshold: '0.5' }, { id: 'n1', kind: 'new-asset' }, { id: 'v1', kind: 'value-change', pct: 5 }, { id: 'off', kind: 'movement', enabled: false }) });
  assert.deepEqual(ev.map((e) => e.ruleId).sort(), ['b1', 'm1', 'n1', 'v1']);
  assert.equal(ev.find((e) => e.ruleId === 'm1')!.severity, 'attention');
  assert.equal(ev.find((e) => e.ruleId === 'm1')!.id, 'm1|ethereum|0xA|0xh|0');
  assert.ok(ev.every((e) => /podem chegar com atraso|pode chegar com atraso/.test(e.note)));
  assert.equal(evaluate({ ...base, rules: rules({ id: 'm1', kind: 'movement', direction: 'out', threshold: '5' }) }).length, 0);
  // sem leitura anterior: só movimentação dispara (cruzamento/novidade exigem comparação)
  assert.deepEqual(evaluate({ ...base, prev: null, rules: rules({ id: 'b1', kind: 'balance', asset: 'ethereum|native', op: 'below', threshold: '0.5' }, { id: 'n1', kind: 'new-asset' }) }), []);
  // balance só dispara no cruzamento
  assert.equal(evaluate({ rules: rules({ id: 'b1', kind: 'balance', asset: 'ethereum|native', op: 'below', threshold: '0.5' }), prev: curr, curr: lite(3, [['native', '0.1', '1000']]), movements: [] }).length, 0);
  assert.throws(() => validateRule({ id: 'x', kind: 'nope' }));
  assert.throws(() => validateRule({ id: 'x', kind: 'balance', asset: 'a|b', op: 'below' }));
  assert.throws(() => validateRule({ id: 'x', kind: 'movement', threshold: '1e9' }));
});

test('monitor: linha de base sem alertas; novo evento uma vez; estado persiste; sink com falha não derruba', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kpf-'));
  try {
    const { svc, d } = mk();
    const notified: string[] = [];
    const store = new FileWatchStore(join(dir, 'watch.json'));
    const mon = new PortfolioMonitor({ service: svc, entries: [{ network: ETH, address: ADDR, label: 'Tesouraria' }], store, sink: { notify: (e) => { notified.push(e.id); throw new Error('sink down'); } } });
    const t1 = await mon.tick();
    assert.equal(t1.ok, true);
    assert.deepEqual(t1.newEvents, []); // baseline: o histórico existente não gera alerta
    const extra: Transfer = { ...d.transfers[0]!, txHash: '0x' + 'f1'.repeat(32), to: ADDR, from: ADDR2 };
    d.transfers.push(extra);
    const t2 = await mon.tick();
    assert.equal(t2.newEvents.filter((e) => e.kind === 'movement').length, 1);
    assert.equal(t2.newEvents[0]!.label, 'Tesouraria');
    assert.equal(notified.length, t2.newEvents.length);
    const t3 = await mon.tick();
    assert.equal(t3.newEvents.length, 0); // deduplicado
    const st = mon.status();
    assert.equal(st.run.runs, 3);
    assert.equal(st.lastTotalUsd, '5002.00');
    assert.ok(st.events.length >= 1);
    // novo monitor com o mesmo arquivo: lembra o que já viu
    const mon2 = new PortfolioMonitor({ service: svc, entries: [{ network: ETH, address: ADDR }], store });
    assert.equal(mon2.status().events.length, st.events.length);
    assert.equal((await mon2.tick()).newEvents.length, 0);
    assert.doesNotMatch(readFileSync(join(dir, 'watch.json'), 'utf8'), /seed|private|mnemonic/i);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('monitor: falha de leitura não derruba; erro fica no estado; MemoryWatchStore isola cópias', async () => {
  const { svc, d } = mk();
  const store = new MemoryWatchStore();
  const mon = new PortfolioMonitor({ service: svc, entries: [{ network: ETH, address: ADDR }], store });
  d.failing.add('getWallet'); d.failing.add('getTransfers');
  const r = await mon.tick();
  assert.equal(r.ok, true); // falhas por endereço são reportadas no snapshot, não derrubam o ciclo
  assert.equal(mon.status().lastComplete, false);
  assert.equal(store.load()!.run.runs, 1);
  assert.notEqual(store.load(), store.load());
});
