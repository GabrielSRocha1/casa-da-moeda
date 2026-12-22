import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ChainIntelError, amountFromRaw, type Contract, type Token, type Transfer } from '../src/index.ts';
import { TokenIntelligence, compareTokens, parseItems, type IntelBackend, type IntelIndex } from '../src/token/index.ts';
import type { TransferRecord } from '../src/indexer/types.ts';
import { ETH, SOL, TOKEN, ADDR, ADDR2, stub } from './scan-fixture.ts';
import { code } from './token-pure.test.ts';

const ZERO = '0x0000000000000000000000000000000000000000';
const DEAD = '0x000000000000000000000000000000000000dEaD';
const OWNER = ADDR;
const iso = (s: number) => ({ unixMs: s * 1000, iso: new Date(s * 1000).toISOString() });
const tr = (i: number, from: string, to: string, raw: string): Transfer => ({ network: ETH, txHash: '0x' + i.toString(16).padStart(64, '0'), index: '0', kind: 'transfer', from, to, asset: { kind: 'token', id: TOKEN, symbol: 'USDT', decimals: 6, standard: 'erc20' }, amount: amountFromRaw(raw, 6), block: { number: String(900 + i), hash: null }, timestamp: iso(1_700_000_000 + i), native: {} });

interface Over { token?: Partial<Token> | null; contract?: Partial<Contract>; probes?: Record<string, unknown>; bytecode?: string | null; transfers?: Transfer[]; burned?: Record<string, string>; failTransfers?: boolean; solToken?: Token }
function backend(o: Over = {}): IntelBackend & { calls: Record<string, number> } {
  const s = stub();
  const calls: Record<string, number> = {};
  const c = (k: string) => { calls[k] = (calls[k] ?? 0) + 1; };
  const bc = o.bytecode === undefined ? code('transfer(address,uint256)', 'mint(address,uint256)', 'owner()', 'pause()', 'unpause()', 'addBlackList(address)') : o.bytecode;
  return {
    ...s.backend, calls,
    async getToken(n, id) {
      c('getToken');
      if (n === SOL) { if (!o.solToken) throw new ChainIntelError('not_found', 'mint not found'); return o.solToken; }
      if (id.toLowerCase() !== TOKEN.toLowerCase()) throw new ChainIntelError('not_found', 'token not found');
      return { network: n, id: TOKEN, standard: 'erc20', symbol: 'USDT', name: 'Tether USD', decimals: 6, totalSupply: amountFromRaw('1000000000', 6), native: {}, ...(o.token ?? {}) } as Token;
    },
    async getContract(n, a) { c('getContract'); return { network: n, address: a, kind: 'contract', isContract: true, codeSize: 100, codeHash: '0x1', standards: ['erc20'], implementation: null, native: bc ? { bytecode: bc, probes: o.probes ?? { owner: OWNER, paused: false } } : {}, ...(o.contract ?? {}) }; },
    async getTransfers() { c('getTransfers'); if (o.failTransfers) throw new ChainIntelError('upstream_unavailable', 'nó fora do ar'); const items = o.transfers ?? [tr(1, ADDR, ADDR2, '5000000'), tr(2, ZERO, ADDR, '100000000'), tr(3, ADDR2, DEAD, '2000000')]; return { items, nextCursor: null, warnings: [] }; },
    async getTokenBalances(n, a) {
      c('getTokenBalances');
      const raw = o.burned?.[a.toLowerCase()] ?? '0';
      return { items: [{ network: n, address: a, asset: { kind: 'token', id: TOKEN, symbol: 'USDT', decimals: 6, standard: 'erc20' }, amount: amountFromRaw(raw, 6), atBlock: null, native: {} }], nextCursor: null, warnings: [] };
    },
  };
}
const BURNED = { [DEAD.toLowerCase()]: '100000000' }; // 100 tokens em 0x…dEaD

describe('Token Intelligence — perfil EVM sem fontes de terceiros', () => {
  it('on-chain onde há leitura; indisponível (com motivo e requisito) onde exigiria fonte externa', async () => {
    const ti = new TokenIntelligence({ backend: backend({ burned: BURNED }) });
    const p = await ti.profile(ETH, TOKEN);
    assert.equal(p.identity.name.origin, 'onchain');
    assert.match((p.identity.name.warnings ?? []).join(' '), /autodeclarados/);
    assert.equal(p.identity.decimals.value, 6);
    assert.equal(p.supply.total.value!.value, '1000');
    assert.equal(p.supply.burned.origin, 'onchain');
    assert.equal(p.supply.burned.value!.value, '100');
    // circulante: limite superior estimado, nunca "verificado"
    assert.equal(p.supply.circulating.origin, 'estimated');
    assert.equal(p.supply.circulating.value!.method, 'upper-bound');
    assert.equal(p.supply.circulating.value!.amount.value, '900');
    assert.match(p.supply.circulating.basis!, /LIMITE SUPERIOR/);
    // holders, mercado: indisponíveis com requisito
    assert.equal(p.holders.top.origin, 'unavailable');
    assert.match(p.holders.top.requires!, /HolderSource/);
    for (const f of [p.market.price, p.market.priceHistory, p.market.pools, p.market.tradeActivity, p.market.liquidity, p.market.marketCap]) assert.equal(f.origin, 'unavailable');
    assert.equal(p.market.price.requires, 'PriceHistorySource');
    assert.equal(p.permissions.origin, 'onchain');
    assert.equal(p.risk.origin, 'estimated');
    assert.deepEqual(p.provenance.sourcesUsed, [`rpc:${ETH}`]);
  });
  it('permissões EVM: mint/pausa/blacklist com owner ativo; indicadores "cautela", sem veredito', async () => {
    const p = await new TokenIntelligence({ backend: backend() }).profile(ETH, TOKEN);
    const f = (c: string) => p.permissions.value!.findings.find((x) => x.capability === c)!;
    assert.equal(f('mint').status, 'active'); assert.equal(f('mint').holder, OWNER);
    assert.equal(f('pause').status, 'active'); assert.equal(f('blacklist').status, 'active');
    assert.equal(f('upgrade').status, 'not-detected');
    const ids = p.risk.value!.indicators.map((i) => i.id);
    assert.ok(ids.includes('mint-active') && ids.includes('pause-active') && ids.includes('blacklist-active'));
    assert.ok(p.risk.value!.indicators.filter((i) => i.level === 'caution').length >= 3);
    assert.ok(p.risk.value!.notEvaluated.length >= 6);
    assert.ok(!/seguro|legítimo|lastreado/i.test(p.risk.value!.summary));
  });
  it('mint e burn por endereços zero na janela de transferências, com janela declarada', async () => {
    const p = await new TokenIntelligence({ backend: backend() }).profile(ETH, TOKEN);
    assert.equal(p.issuance.mintedInWindow.value, '100');
    assert.equal(p.issuance.burnedInWindow.value, '2');
    assert.deepEqual(p.issuance.events.value!.map((e) => e.kind).sort(), ['burn', 'mint']);
    assert.match(p.issuance.events.basis!, /apenas as 3 transferências/);
    assert.equal(p.transfers.recent.value!.length, 3);
    assert.equal(p.transfers.stats.origin, 'estimated');
    assert.equal(p.transfers.stats.value!.sampleSize, 3);
    assert.equal(p.transfers.stats.value!.largest!.amount, '100');
  });
  it('transferências indisponíveis → seções degradam com motivo; perfil continua', async () => {
    const p = await new TokenIntelligence({ backend: backend({ failTransfers: true }) }).profile(ETH, TOKEN);
    assert.equal(p.transfers.recent.origin, 'unavailable');
    assert.match(p.transfers.recent.reason!, /nó fora do ar/);
    assert.equal(p.transfers.recent.retriable, true);
    assert.equal(p.issuance.events.origin, 'unavailable');
    assert.equal(p.identity.symbol.value, 'USDT');
  });
  it('sem bytecode → permissões indisponíveis e indicador explícito de que isso não é ausência de risco', async () => {
    const p = await new TokenIntelligence({ backend: backend({ bytecode: null }) }).profile(ETH, TOKEN);
    assert.equal(p.permissions.origin, 'unavailable');
    assert.ok(p.risk.value!.indicators.some((i) => i.id === 'permissions-unavailable'));
  });
  it('rede não habilitada e token inexistente propagam erros tipados', async () => {
    const ti = new TokenIntelligence({ backend: backend() });
    await assert.rejects(ti.profile('bitcoin', 'x'), (e: ChainIntelError) => e.code === 'not_configured');
    await assert.rejects(ti.profile('nao-existe', 'x'), (e: ChainIntelError) => e.code === 'not_found');
    await assert.rejects(ti.profile(ETH, '0xdead'), (e: ChainIntelError) => e.code === 'not_found');
  });
  it('cache: perfil repetido não repete chamadas ao nó', async () => {
    const b = backend();
    const ti = new TokenIntelligence({ backend: b });
    await ti.profile(ETH, TOKEN); const n = b.calls.getToken;
    await ti.profile(ETH, TOKEN);
    assert.equal(b.calls.getToken, n);
  });
});

describe('Token Intelligence — fontes de terceiros', () => {
  const holders = { id: 'hs', async holders() { return { count: 1234, asOf: '2026-12-14T00:00:00Z', items: [{ address: ADDR, raw: '600000000', label: 'Tesouraria?' }, { address: ADDR2, raw: '100000000' }, { address: DEAD, raw: '100000000' }, { address: 'lixo', raw: 'não-numérico' }] }; } };
  const pools = { id: 'dexsrc', async pools() { return { asOf: null, items: [{ address: '0xpool1', dex: 'dexA', pair: 'USDT/ETH', liquidityUsd: '5000.50', volume24hUsd: '12', createdAt: null }, { address: '0xpool2', dex: 'dexB', pair: 'USDT/X', liquidityUsd: 'abc', volume24hUsd: null, createdAt: null }] }; }, async activity() { return { asOf: null, data: { window: '24h' as const, buys: 10, sells: 4, buyVolumeUsd: '100', sellVolumeUsd: 'x' } }; } };
  const prices = { id: 'px', async current() { return { usd: '1.5', asOf: '2026-12-14T00:00:00Z' }; }, async history() { return { asOf: null, points: [{ t: 1, usd: '1' }, { t: 2, usd: '1.5' }, { t: 3, usd: '-2' }] }; } };
  const make = (extra = {}) => new TokenIntelligence({ backend: backend({ burned: BURNED }), holders, pools, prices, ...extra });

  it('holders de terceiros: origem third-party, linhas inválidas descartadas, % sobre o supply total', async () => {
    const p = await make().profile(ETH, TOKEN);
    assert.equal(p.holders.top.origin, 'third-party');
    assert.equal(p.holders.top.source, 'hs');
    assert.equal(p.holders.count.value, 1234);
    assert.deepEqual(p.holders.top.value!.map((h) => h.sharePct), [60, 10, 10]);
    assert.equal(p.holders.top.value!.find((h) => h.address === DEAD)!.label!.kind, 'burn'); // convenção, não rótulo de terceiros
    assert.equal(p.holders.concentration.value!.top1Pct, 60);
    assert.equal(p.holders.concentration.value!.excludingLabeled!.top1Pct, 60);
    assert.match((p.holders.top.warnings ?? []).join(' '), /não a verificou/);
    const r = p.risk.value!.indicators.find((i) => i.id === 'concentration-top1')!;
    assert.equal(r.level, 'elevated'); assert.equal(r.origin, 'third-party');
  });
  it('mercado: preço/pools de terceiros; capitalização e FDV estimados com aritmética exata', async () => {
    const p = await make().profile(ETH, TOKEN);
    assert.equal(p.market.price.origin, 'third-party');
    assert.equal(p.market.price.value!.value, '1.5');
    assert.equal(p.market.marketCap.origin, 'estimated');
    assert.equal(p.market.marketCap.value!.value, '1350.00'); // 900 × 1.5
    assert.match((p.market.marketCap.warnings ?? []).join(' '), /superestimada/);
    assert.equal(p.market.fullyDilutedValue.value!.value, '1500.00'); // 1000 × 1.5
    assert.equal(p.market.pools.origin, 'third-party');
    assert.equal(p.market.pools.value![1]!.liquidityUsd, null); // "abc" descartado
    assert.equal(p.market.liquidity.value!.value, '5000.50');
    assert.equal(p.market.priceHistory.value!.points.length, 2); // ponto negativo descartado
    assert.equal(p.market.priceHistory.value!.changePct, 50);
    assert.equal(p.market.tradeActivity.value!.buys, 10);
    assert.equal(p.market.tradeActivity.value!.sellVolumeUsd, null);
    assert.ok(p.risk.value!.indicators.some((i) => i.id === 'low-liquidity' && i.origin === 'third-party'));
    for (const s of ['hs', 'dexsrc', 'px']) assert.ok(p.provenance.sourcesUsed.includes(s));
  });
  it('supply circulante de terceiros prevalece e é marcado como tal', async () => {
    const supply = { id: 'sp', async circulating() { return { raw: '700000000', asOf: null }; } };
    const p = await make({ supply }).profile(ETH, TOKEN);
    assert.equal(p.supply.circulating.origin, 'third-party');
    assert.equal(p.supply.circulating.value!.method, 'third-party');
    assert.equal(p.market.marketCap.value!.value, '1050.00');
  });
  it('rótulos do operador (bloqueado) entram no circulante estimado', async () => {
    const labels = { id: 'ops', list: () => [{ address: ADDR2, label: 'Vesting', kind: 'locked' as const, source: 'operador' }] };
    const b = backend({ burned: { ...BURNED, [ADDR2.toLowerCase()]: '200000000' } });
    const p = await new TokenIntelligence({ backend: b, labels }).profile(ETH, TOKEN);
    assert.equal(p.supply.circulating.value!.method, 'total-minus-burned-and-locked');
    assert.equal(p.supply.circulating.value!.amount.value, '700');
  });
  it('fonte que falha ou estoura o tempo → seção indisponível com motivo; o resto do perfil permanece', async () => {
    const bad = { id: 'ruim', async holders(): Promise<never> { throw new Error('HTTP 500'); } };
    const slow = { id: 'lenta', async current() { return new Promise<never>(() => undefined); }, async history() { return new Promise<never>(() => undefined); } };
    const p = await new TokenIntelligence({ backend: backend(), holders: bad, prices: slow, sourceTimeoutMs: 30 }).profile(ETH, TOKEN);
    assert.equal(p.holders.top.origin, 'unavailable');
    assert.match(p.holders.top.reason!, /ruim.*HTTP 500/);
    assert.equal(p.market.price.origin, 'unavailable');
    assert.match(p.market.price.reason!, /lenta.*timeout/);
    assert.equal(p.identity.symbol.origin, 'onchain');
  });
  it('preço inválido de terceiros é rejeitado', async () => {
    const p = await new TokenIntelligence({ backend: backend(), prices: { id: 'px', async current() { return { usd: '-1', asOf: '' }; }, async history() { return { asOf: null, points: [] }; } } }).profile(ETH, TOKEN);
    assert.equal(p.market.price.origin, 'unavailable');
    assert.equal(p.market.priceHistory.origin, 'unavailable');
  });
});

// ── Solana com índice próprio ──
const solMint = (supply: string, info: Record<string, unknown> = {}): Token => ({ network: SOL, id: 'MintX', standard: 'spl-token', symbol: null, name: null, decimals: 6, totalSupply: amountFromRaw(supply, 6), native: { value: { owner: 'Tok', data: { parsed: { type: 'mint', info: { isInitialized: true, mintAuthority: 'MintAuth', freezeAuthority: null, supply, decimals: 6, ...info } } } } } });
const rec = (o: Partial<TransferRecord> & { kind: TransferRecord['kind']; amount: string }): TransferRecord => ({ id: String(Math.random()), network: SOL, height: '10', signature: 'sig' + Math.random().toString(36).slice(2), ix: 0, inner: null, from: null, to: null, fromOwner: null, toOwner: null, mint: 'MintX', decimals: 6, program: 'T', time: 1_700_000_000, ...o });
const ix = (recs: TransferRecord[]): IntelIndex => ({ getTransfers: (o) => recs.slice(0, o.limit ?? 1000), getToken: () => null, coverage: () => ({ startHeight: '1', cursor: '100', finalizedCursor: '90', status: 'running' as const }) });
const solRecs = [rec({ kind: 'spl-mint', to: 'ta', toOwner: 'A', amount: '1000' }), rec({ kind: 'spl-transfer', from: 'ta', fromOwner: 'A', to: 'tb', toOwner: 'B', amount: '300' })];

describe('Token Intelligence — Solana', () => {
  it('holders reconstruídos do índice SÓ viram on-chain quando fecham exatamente com o supply total', async () => {
    const ti = new TokenIntelligence({ backend: backend({ solToken: solMint('1000') }), localIndexes: { [SOL]: { query: ix(solRecs) } } });
    const p = await ti.profile(SOL, 'MintX');
    assert.equal(p.holders.top.origin, 'onchain');
    assert.equal(p.holders.top.source, 'kiryat-index');
    assert.equal(p.holders.count.value, 2);
    assert.deepEqual(p.holders.top.value!.map((h) => [h.address, h.sharePct]), [['A', 70], ['B', 30]]);
    assert.match(p.holders.top.basis!, /soma = supply total \(verificado\)/);
    assert.equal(p.issuance.mintedInWindow.value, '0.001');
    assert.equal(p.issuance.events.origin, 'onchain');
    assert.match(p.issuance.events.basis!, /blocos 1–100/);
  });
  it('cobertura incompleta (não fecha com o supply) → estimado/parcial, contagem como limite inferior', async () => {
    const ti = new TokenIntelligence({ backend: backend({ solToken: solMint('5000') }), localIndexes: { [SOL]: { query: ix(solRecs) } } });
    const p = await ti.profile(SOL, 'MintX');
    assert.equal(p.holders.top.origin, 'estimated');
    assert.match(p.holders.top.basis!, /PARCIAL.*cobre 20%/);
    assert.equal(p.holders.count.origin, 'estimated');
    assert.match(p.holders.count.basis!, /inferior/);
    assert.ok(p.risk.value!.indicators.some((i) => i.id === 'holders-partial'));
    assert.equal(p.holders.top.value![0]!.sharePct, 14); // 700 / 5000
  });
  it('sem índice nem fonte → holders indisponíveis (não chuta)', async () => {
    const p = await new TokenIntelligence({ backend: backend({ solToken: solMint('1000') }) }).profile(SOL, 'MintX');
    assert.equal(p.holders.top.origin, 'unavailable');
    assert.equal(p.issuance.events.origin, 'unavailable');
  });
  it('permissões lidas do mint: mint authority ativa e freeze encerrada', async () => {
    const p = await new TokenIntelligence({ backend: backend({ solToken: solMint('1000') }) }).profile(SOL, 'MintX');
    const f = (c: string) => p.permissions.value!.findings.find((x) => x.capability === c)!;
    assert.equal(f('mint').status, 'active'); assert.equal(f('mint').holder, 'MintAuth');
    assert.equal(f('freeze').status, 'renounced');
    assert.match(p.permissions.value!.method, /exato/);
    assert.ok(p.risk.value!.indicators.some((i) => i.id === 'mint-active'));
  });
  it('família sem análise implementada → indisponível com requisito', async () => {
    const s = stub({ enableBitcoin: true });
    const b: IntelBackend = { ...backend(), listNetworks: s.backend.listNetworks, async getToken(n) { return { network: n, id: 'T', standard: 'x', symbol: null, name: null, decimals: null, totalSupply: null, native: {} }; } };
    const p = await new TokenIntelligence({ backend: b }).profile('bitcoin', 'T');
    assert.equal(p.permissions.origin, 'unavailable');
    assert.match(p.permissions.reason!, /ainda não implementada/);
    assert.equal(p.supply.total.origin, 'unavailable');
    assert.equal(p.supply.circulating.origin, 'unavailable');
    assert.equal(p.identity.name.origin, 'unavailable');
  });
});

describe('Token Intelligence — comparação', () => {
  const ti = () => new TokenIntelligence({ backend: backend({ solToken: solMint('1000') }) });
  it('parseItems valida formato, quantidade (2–5) e duplicados', () => {
    assert.deepEqual(parseItems(`${ETH}:${TOKEN}, ${SOL}:MintX`), [{ network: ETH, id: TOKEN }, { network: SOL, id: 'MintX' }]);
    assert.throws(() => parseItems('so-um:x'), /ao menos 2/);
    assert.throws(() => parseItems('a:1,b:2,c:3,d:4,e:5,f:6'), /no máximo 5/);
    assert.throws(() => parseItems('semformato,b:2'), /rede:id/);
    assert.throws(() => parseItems(`${ETH}:${TOKEN},${ETH}:${TOKEN.toLowerCase()}`), /repetidos/);
  });
  it('linhas alinhadas, origem por célula, diferenças marcadas, sem ranking', async () => {
    const c = await compareTokens(ti(), parseItems(`${ETH}:${TOKEN},${SOL}:MintX`));
    assert.equal(c.tokens.length, 2);
    const row = (k: string) => c.rows.find((r) => r.key === k)!;
    assert.deepEqual(row('symbol').cells.map((x) => x.text), ['USDT', null]);
    assert.equal(row('symbol').differs, true);
    assert.equal(row('symbol').cells[1]!.origin, 'unavailable');
    assert.equal(row('decimals').differs, false);
    assert.equal(row('total').cells[0]!.text, '1000');
    assert.equal(row('perm-mint').cells[0]!.text?.startsWith('ativo'), true);
    assert.match(row('perm-freeze').cells[1]!.text ?? '', /renunciado/);
    assert.ok(c.notes.some((n) => /não ordena, pontua nem classifica/.test(n)));
    assert.ok(!('rank' in c) && !('score' in c));
    for (const r of c.rows) assert.equal(r.cells.length, 2);
  });
  it('token que falha vira erro por item; os demais continuam', async () => {
    const c = await compareTokens(ti(), [{ network: ETH, id: TOKEN }, { network: ETH, id: '0xdead' }]);
    assert.equal(c.tokens[0]!.error, null);
    assert.equal(c.tokens[1]!.error!.code, 'not_found');
    assert.equal(c.rows.find((r) => r.key === 'symbol')!.cells[1]!.text, null);
  });
});
