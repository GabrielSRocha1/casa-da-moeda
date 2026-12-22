import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { amountFromRaw } from '../src/model/amount.ts';
import type { Contract, Token } from '../src/model/types.ts';
import { analyzeEvm, analyzeSolana, pushedSelectors, selectorOf } from '../src/token/analyze.ts';
import { buckets, buildEntries, concentration, scanIndex, type IntelIndex } from '../src/token/holders.ts';
import { mulDecimal, summarizeHistory, valueUsd } from '../src/token/market.ts';
import { buildRisk } from '../src/token/risk.ts';
import type { TransferRecord } from '../src/indexer/types.ts';

export const code = (...sigs: string[]): string => '0x' + sigs.map((s) => '63' + selectorOf(s) + '1457').join('') + '00';
const contract = (bytecode: string | null, probes: Record<string, unknown> = {}, extra: Partial<Contract> = {}): Contract => ({ network: 'ethereum', address: '0xabc', kind: 'contract', isContract: true, codeSize: 10, codeHash: '0x1', standards: ['erc20'], implementation: null, native: bytecode ? { bytecode, probes } : {}, ...extra });
const OWNER = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const ZERO = '0x0000000000000000000000000000000000000000';
const status = (r: ReturnType<typeof analyzeEvm>, cap: string) => r.findings.find((f) => f.capability === cap)!;

describe('Token Intelligence — seletores e permissões EVM', () => {
  it('seletores calculados batem com valores conhecidos', () => {
    assert.equal(selectorOf('transfer(address,uint256)'), 'a9059cbb');
    assert.equal(selectorOf('mint(address,uint256)'), '40c10f19');
    assert.equal(selectorOf('pause()'), '8456cb59');
    assert.equal(selectorOf('owner()'), '8da5cb5b');
    assert.equal(selectorOf('upgradeTo(address)'), '3659cfe6');
    assert.equal(selectorOf('paused()'), '5c975abb');
  });
  it('pushedSelectors só conta PUSH4 reais e pula dados de PUSH32', () => {
    const push32 = '7f' + '63a9059cbb'.padEnd(64, '0'); // PUSH32 cujo dado contém 0x63…
    const real = '63' + '40c10f19' + '14';
    const s = pushedSelectors('0x' + push32 + real);
    assert.ok(s.has('40c10f19'));
    assert.ok(!s.has('a9059cbb'));
  });
  it('mint + owner ativo → ativo com o dono; owner zero → renunciado; sem owner legível → presente', () => {
    const c = code('mint(address,uint256)', 'owner()', 'pause()', 'unpause()');
    const a = analyzeEvm({ main: contract(c, { owner: OWNER, paused: false }), impl: null });
    assert.equal(a.analyzed, true);
    assert.equal(status(a, 'mint').status, 'active');
    assert.equal(status(a, 'mint').holder, OWNER);
    assert.equal(status(a, 'pause').status, 'active');
    assert.match(status(a, 'pause').evidence, /paused\(\) = falso/);
    assert.equal(status(a, 'ownership').status, 'active');
    const r = analyzeEvm({ main: contract(c, { owner: ZERO }), impl: null });
    assert.equal(status(r, 'mint').status, 'renounced');
    assert.equal(status(r, 'ownership').status, 'renounced');
    const p = analyzeEvm({ main: contract(code('mint(address,uint256)')), impl: null });
    assert.equal(status(p, 'mint').status, 'present');
    assert.equal(status(p, 'mint').holder, null);
    assert.ok(status(p, 'mint').caveat);
  });
  it('sem seletores → "não detectado" com ressalva de heurística (nunca "ausente garantido")', () => {
    const a = analyzeEvm({ main: contract(code('transfer(address,uint256)', 'balanceOf(address)')), impl: null });
    for (const cap of ['mint', 'freeze', 'pause', 'blacklist', 'upgrade', 'ownership', 'fees']) assert.equal(status(a, cap).status, 'not-detected');
    assert.match(status(a, 'mint').caveat ?? '', /Heurística/);
  });
  it('blacklist, taxas e restrições são detectados; proxy EIP-1967 usa o código da implementação', () => {
    const impl = contract(code('addBlackList(address)', 'setTaxFee(uint256)', 'enableTrading()', 'upgradeTo(address)'), {}, { address: '0ximpl' });
    const proxy = contract(code('transfer(address,uint256)'), {}, { standards: ['eip1967-proxy'], implementation: '0ximpl' });
    const a = analyzeEvm({ main: proxy, impl });
    assert.equal(status(a, 'blacklist').status, 'present');
    assert.match(status(a, 'blacklist').evidence, /implementação/);
    assert.equal(status(a, 'fees').status, 'present');
    assert.equal(status(a, 'trading-restriction').status, 'present');
    assert.equal(status(a, 'upgrade').status, 'present');
    assert.match(status(a, 'upgrade').caveat ?? '', /administrador do proxy/);
  });
  it('clone EIP-1167 não é upgradeável, mas a evidência cita o destino', () => {
    const a = analyzeEvm({ main: contract(code('transfer(address,uint256)'), {}, { standards: ['eip1167-minimal-proxy'], implementation: '0ximpl' }), impl: null });
    assert.equal(status(a, 'upgrade').status, 'not-detected');
    assert.match(status(a, 'upgrade').evidence, /0ximpl/);
  });
  it('sem bytecode → análise indisponível (não finge resultado)', () => {
    const a = analyzeEvm({ main: contract(null), impl: null });
    assert.equal(a.analyzed, false);
    assert.equal(a.findings.length, 0);
    assert.match(a.reason ?? '', /bytecode/);
  });
});

const solToken = (info: Record<string, unknown>): Token => ({ network: 'solana', id: 'MintX', standard: 'spl-token', symbol: null, name: null, decimals: 6, totalSupply: amountFromRaw('1000', 6), native: { value: { owner: 'T', data: { parsed: { type: 'mint', info } } } } });
describe('Token Intelligence — Solana', () => {
  it('autoridades ativas e encerradas', () => {
    const a = analyzeSolana(solToken({ isInitialized: true, mintAuthority: 'AuthA', freezeAuthority: null }));
    assert.equal(a.findings.find((f) => f.capability === 'mint')!.status, 'active');
    assert.equal(a.findings.find((f) => f.capability === 'mint')!.holder, 'AuthA');
    assert.equal(a.findings.find((f) => f.capability === 'freeze')!.status, 'renounced');
  });
  it('extensões Token-2022: delegado permanente, taxa, hook, pausa, fechamento, conta congelada', () => {
    const a = analyzeSolana(solToken({
      isInitialized: true, mintAuthority: null, freezeAuthority: 'F',
      extensions: [
        { extension: 'permanentDelegate', state: { delegate: 'Del' } },
        { extension: 'transferFeeConfig', state: { transferFeeConfigAuthority: 'FeeAuth', withdrawWithheldAuthority: 'W', newerTransferFee: { transferFeeBasisPoints: 250, maximumFee: '1000' } } },
        { extension: 'transferHook', state: { authority: 'H', programId: 'Hook1' } },
        { extension: 'pausableConfig', state: { authority: 'P', paused: true } },
        { extension: 'mintCloseAuthority', state: { closeAuthority: 'C' } },
        { extension: 'defaultAccountState', state: { accountState: 'frozen' } },
        { extension: 'metadataPointer', state: {} },
      ],
    }));
    const by = (c: string) => a.findings.filter((f) => f.capability === c);
    assert.equal(by('permanent-delegate')[0]!.holder, 'Del');
    assert.match(by('fees')[0]!.evidence, /250 bps/);
    assert.equal(by('transfer-hook')[0]!.status, 'active');
    assert.match(by('pause')[0]!.evidence, /pausado agora: sim/);
    assert.equal(by('close')[0]!.holder, 'C');
    assert.ok(by('freeze').some((f) => /frozen/.test(f.evidence)));
    assert.equal(a.findings.length, 2 + 6); // metadataPointer é só informativo
  });
  it('formato inesperado → não analisado', () => {
    assert.equal(analyzeSolana({ ...solToken({}), native: {} }).analyzed, false);
  });
});

describe('Token Intelligence — holders e concentração', () => {
  const total = 1000n;
  const rows = [{ address: 'A', raw: 600n }, { address: 'B', raw: 250n }, { address: 'C', raw: 100n }, { address: 'D', raw: 50n }, { address: 'Z', raw: 0n }];
  const entries = buildEntries(rows, total, 0, (a) => (a === 'A' ? { label: 'queima', kind: 'burn', source: 'convention' } : null));
  it('ordena, ignora saldo zero e calcula % por inteiros', () => {
    assert.deepEqual(entries.map((e) => [e.rank, e.address, e.sharePct]), [[1, 'A', 60], [2, 'B', 25], [3, 'C', 10], [4, 'D', 5]]);
  });
  it('métricas: top-N, HHI, carteiras para >50%, exclusão de rotulados', () => {
    const c = concentration(entries, total, 0);
    assert.equal(c.top1Pct, 60); assert.equal(c.top5Pct, 100); assert.equal(c.top10Pct, 100);
    assert.equal(c.holdersFor50Pct, 1);
    assert.equal(c.hhi, Math.round(60 * 60 + 25 * 25 + 10 * 10 + 5 * 5));
    assert.deepEqual(c.excludingLabeled, { top1Pct: 25, top10Pct: 40 });
    assert.equal(c.listedSharePct, 100);
  });
  it('sem supply total → métricas nulas (não inventa)', () => {
    const c = concentration(buildEntries(rows, null, 0, () => null), null, 0);
    assert.equal(c.top1Pct, null); assert.equal(c.hhi, null);
  });
  it('faixas somam o que foi listado', () => {
    const b = buckets(entries, total);
    assert.equal(b.reduce((a, x) => a + x.holders, 0), 4);
    assert.equal(b[0]!.holders, 3); // 60%, 25% e 10% (limite inclusivo)
  });
});

const rec = (o: Partial<TransferRecord> & { kind: TransferRecord['kind']; amount: string }): TransferRecord => ({ id: String(Math.random()), network: 'solana', height: '10', signature: 'sig' + Math.random(), ix: 0, inner: null, from: null, to: null, fromOwner: null, toOwner: null, mint: 'MintX', decimals: 6, program: 'T', time: 1_700_000_000, ...o });
const fakeIndex = (recs: TransferRecord[], cov: { startHeight: string; cursor: string } | null = { startHeight: '1', cursor: '100' }): IntelIndex => ({
  getTransfers: (o) => recs.slice(0, o.limit ?? 1000), getToken: () => null, coverage: () => (cov ? { ...cov, finalizedCursor: cov.cursor, status: 'running' as const } : null),
});
describe('Token Intelligence — reconstrução de saldos pelo índice', () => {
  it('soma mints/transferências/burns por dono', () => {
    const ix = fakeIndex([rec({ kind: 'spl-mint', to: 'ta1', toOwner: 'A', amount: '1000' }), rec({ kind: 'spl-transfer', from: 'ta1', fromOwner: 'A', to: 'tb1', toOwner: 'B', amount: '300' }), rec({ kind: 'spl-burn', from: 'tb1', fromOwner: 'B', amount: '50' })]);
    const s = scanIndex(ix, 'MintX', 100)!;
    assert.equal(s.balances.get('A'), 700n); assert.equal(s.balances.get('B'), 250n);
    assert.equal(s.mints.length, 1); assert.equal(s.burns.length, 1); assert.equal(s.negatives, 0); assert.equal(s.truncated, false);
  });
  it('saldo negativo e truncamento são reportados; sem cobertura → null', () => {
    const neg = scanIndex(fakeIndex([rec({ kind: 'spl-transfer', from: 'x', fromOwner: 'X', to: 'y', toOwner: 'Y', amount: '5' })]), 'MintX', 100)!;
    assert.equal(neg.negatives, 1);
    const many = scanIndex(fakeIndex([rec({ kind: 'spl-mint', to: 'a', toOwner: 'A', amount: '1' }), rec({ kind: 'spl-mint', to: 'a', toOwner: 'A', amount: '1' })]), 'MintX', 1)!;
    assert.equal(many.truncated, true); assert.equal(many.records, 1);
    assert.equal(scanIndex(fakeIndex([], null), 'MintX', 10), null);
  });
});

describe('Token Intelligence — matemática de mercado', () => {
  it('multiplicação decimal exata, sem float', () => {
    assert.equal(mulDecimal('900', '1.5'), '1350.00');
    assert.equal(mulDecimal('0.1', '0.2', 4), '0.0200');
    assert.equal(mulDecimal('123456789012345678', '0.000001'), '123456789012.35');
    assert.equal(valueUsd(amountFromRaw('900000000', 6), '1.5'), '1350.00');
    assert.equal(valueUsd(amountFromRaw('1', 6), 'abc'), null);
  });
  it('histórico: descarta inválidos/duplicados e calcula variação', () => {
    const h = summarizeHistory([{ t: 3, usd: '3' }, { t: 1, usd: '1' }, { t: 2, usd: '-5' }, { t: 1, usd: '9' }, { t: 4, usd: 'x' }, { t: 0, usd: '2' }]);
    assert.deepEqual(h.points.map((p) => p.t), [1, 3]);
    assert.equal(h.changePct, 200); assert.equal(h.min, '1'); assert.equal(h.max, '3');
    assert.equal(summarizeHistory([]).changePct, null);
  });
});

describe('Token Intelligence — indicadores de risco', () => {
  const base = { permissions: { findings: [], analyzed: true }, concentration: null, holdersComplete: null, holdersAvailable: false, totalSupplyKnown: true, liquidityUsd: null, poolSourceConfigured: false, poolsFound: null, mintedInWindow: false, thresholds: { top1Elevated: 50, top1Caution: 20, top10Caution: 80, lowLiquidityUsd: 10_000 } };
  it('sempre lista o que não foi avaliado e traz o aviso; nunca usa o termo "seguro" como veredito', () => {
    const r = buildRisk(base);
    assert.ok(r.notEvaluated.length >= 6);
    assert.match(r.disclaimer, /NÃO afirma/);
    assert.ok(!/seguro|legítimo/i.test(r.summary + r.indicators.map((i) => i.title + i.detail).join(' ')));
    assert.ok(r.indicators.some((i) => i.id === 'holders-unavailable' && /NÃO indica ausência/.test(i.detail)));
    assert.ok(r.notEvaluated.some((x) => /Liquidez/.test(x)));
  });
  it('delegado permanente é elevado; concentração usa heurística declarada', () => {
    const r = buildRisk({ ...base, permissions: { analyzed: true, findings: [{ capability: 'permanent-delegate', status: 'active', holder: 'D', evidence: 'e', origin: 'onchain', caveat: null }] }, holdersAvailable: true, holdersComplete: true, concentration: { origin: 'onchain', value: { top1Pct: 70, top5Pct: 90, top10Pct: 95, top50Pct: 100, hhi: 5000, holdersFor50Pct: 1, listedSharePct: 100, excludingLabeled: null } } });
    assert.equal(r.indicators[0]!.level, 'elevated');
    const c = r.indicators.find((i) => i.id === 'concentration-top1')!;
    assert.equal(c.level, 'elevated'); assert.match(c.evidence ?? '', /heurística/); assert.equal(c.origin, 'estimated');
    assert.ok(r.indicators.some((i) => i.id === 'concentration-top10'));
  });
  it('análise indisponível vira indicador informativo explícito', () => {
    const r = buildRisk({ ...base, permissions: { findings: [], analyzed: false, reason: 'sem bytecode' } });
    assert.match(r.indicators.find((i) => i.id === 'permissions-unavailable')!.detail, /sem bytecode.*NÃO indica ausência/);
  });
});
