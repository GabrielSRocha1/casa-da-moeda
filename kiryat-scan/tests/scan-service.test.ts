import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ScanService } from '../src/scan/index.ts';
import { ADDR, ADDR2, BLH, ETH, SOL, TOKEN, TXH, caps, stub } from './scan-fixture.ts';
import { drain, makeRig, splTx, transferTx, FakeSolana } from './indexer-fixture.ts';
const ALICE = 'Vote111111111111111111111111111111111111111';
const BOB = 'Stake11111111111111111111111111111111111111';
const MINT = 'So11111111111111111111111111111111111111112';
import { IndexQuery } from '../src/indexer/index.ts';
import { rejects } from './helpers.ts';

const svc = (o: Parameters<typeof stub>[0] = {}, extra: Partial<ConstructorParameters<typeof ScanService>[0]> = {}) => { const s = stub(o); return { ...s, scan: new ScanService({ backend: s.backend, cache: { fastMs: 0, slowMs: 0 }, ...extra }) }; };

describe('Scan — busca universal', () => {
  it('hash de 32 bytes: candidatos de transação e bloco apenas em famílias compatíveis e habilitadas', async () => {
    const { scan } = svc();
    const r = await scan.search(TXH);
    assert.ok(r.interpretations.some((i) => i.kind === 'transaction' && i.network === ETH && i.confidence === 'candidate'));
    assert.ok(r.interpretations.some((i) => i.kind === 'block' && i.network === ETH));
    assert.ok(r.interpretations.every((i) => i.network !== SOL), 'Solana não usa hash hex');
    assert.ok(r.interpretations.every((i) => i.exists === null));
    assert.ok(r.notes.some((n) => /not verified/i.test(n)));
  });
  it('resolve=true confirma existência na rede e marca inexistente', async () => {
    const { scan } = svc();
    const ok = await scan.search(TXH, { resolve: true });
    assert.equal(ok.interpretations.find((i) => i.kind === 'transaction')!.exists, true);
    const no = await scan.search('0x' + '99'.repeat(32), { resolve: true });
    assert.ok(no.interpretations.every((i) => i.exists === false));
  });
  it('endereço EVM: candidatos por rede; contrato é promovido na confirmação', async () => {
    const { scan } = svc();
    const r = await scan.search(TOKEN, { network: ETH, resolve: true });
    assert.equal(r.interpretations.length, 1);
    assert.equal(r.interpretations[0]!.kind, 'contract');
    assert.match(r.interpretations[0]!.href, /^\/n\/ethereum\/contract\//);
    const a = await scan.search(ADDR, { network: ETH, resolve: true });
    assert.equal(a.interpretations[0]!.kind, 'address');
    assert.match(a.interpretations[0]!.note ?? '', /does not distinguish/);
  });
  it('número de bloco, assinatura Solana (exata) e restrição por rede', async () => {
    const { scan } = svc();
    const n = await scan.search('1000');
    assert.ok(n.interpretations.every((i) => i.kind === 'block'));
    const only = await scan.search('1000', { network: ETH });
    assert.equal(only.interpretations.length, 1);
    assert.equal(only.interpretations[0]!.confidence, 'exact');
    const sig = await scan.search('5'.repeat(88));
    assert.deepEqual(sig.interpretations.map((i) => [i.kind, i.network, i.confidence]), [['transaction', SOL, 'exact']]);
  });
  it('símbolo de ativo nativo vem do catálogo; sem diretório, tokens só por endereço (com aviso)', async () => {
    const { scan } = svc();
    const r = await scan.search('eth');
    assert.ok(r.tokens.some((t) => t.origin === 'native' && t.symbol === 'ETH'));
    const usdt = await scan.search('USDT');
    assert.equal(usdt.tokens.length, 0);
    assert.ok(usdt.notes.some((n) => /no token directory/i.test(n)));
  });
  it('diretório de tokens do operador é consultado; falha do diretório não derruba a busca', async () => {
    const dir = { search: async (q: string) => (q.toLowerCase() === 'usdt' ? [{ network: ETH, id: TOKEN, symbol: 'USDT', name: 'Tether USD', decimals: 6 }, { network: 'rede-que-nao-existe', id: 'x', symbol: 'USDT', name: null, decimals: null }] : []) };
    const { scan } = svc({}, { tokens: dir });
    const r = await scan.search('usdt');
    assert.equal(r.tokens.length, 1);
    assert.equal(r.tokens[0]!.origin, 'directory');
    const bad = new ScanService({ backend: stub().backend, tokens: { search: async () => { throw new Error('down'); } } });
    assert.ok(Array.isArray((await bad.search('abc')).tokens));
  });
  it('limita a sondagem e avisa quando há mais candidatos que o limite', async () => {
    const s = stub({ enableBitcoin: true });
    const scan = new ScanService({ backend: s.backend, maxProbe: 1 });
    const r = await scan.search('0x' + '77'.repeat(32), { resolve: true });
    assert.ok(r.notes.some((n) => /1 of \d+ candidates/.test(n)));
    assert.ok(r.interpretations.some((i) => i.exists === null));
  });
  it('entradas inválidas', async () => {
    const { scan } = svc();
    await rejects(scan.search(''), 'invalid_input');
    await rejects(scan.search('x'.repeat(300)), 'invalid_input');
    await rejects(scan.search('a\u0000b'), 'invalid_input');
    await rejects(scan.search('abc', { network: 'nao-existe' }), 'not_found');
    await rejects(scan.search('abc', { network: 'bitcoin' }), 'not_configured');
    await rejects(scan.search('abc', { network: '../x' }), 'invalid_input');
  });
});

describe('Scan — transação', () => {
  it('campos, finalidade probabilística com confirmações, transferências e eventos', async () => {
    const { scan } = svc();
    const p = await scan.transaction(ETH, TXH);
    assert.equal(p.tx.state, 'ok');
    assert.equal(p.tx.data!.value!.value, '1');
    assert.equal(p.finality!.model, 'probabilistic');
    assert.equal(p.finality!.confirmations, 1, 'último bloco = 1 confirmação');
    assert.equal(p.finality!.recommended, 12);
    assert.equal(p.transfers.data!.length, 1);
    assert.equal(p.transfers.data![0]!.amount.value, '1.5');
    assert.equal(p.events.data![0]!.name, 'Transfer');
  });
  it('transação mais antiga tem mais confirmações', async () => {
    const { scan } = svc();
    assert.equal((await scan.transaction(ETH, '0x' + 'ee'.repeat(32))).finality!.confirmations, 501);
  });
  it('não encontrada → not_found; falha de rede → erro retriável (não vira "inexistente")', async () => {
    const { scan, d } = svc();
    await rejects(scan.transaction(ETH, '0x' + '00'.repeat(32)), 'not_found');
    d.failing.add('getTransaction');
    const e = await rejects(scan.transaction(ETH, TXH), 'upstream_unavailable');
    assert.equal(e.retriable, true);
  });
  it('seção sem suporte da rede informa motivo e o que habilitaria — sem dados inventados', async () => {
    const { scan } = svc({ ethCaps: { transfers: { level: 'unsupported', reason: 'needs an indexer', requires: 'enable an indexer provider' }, events: { level: 'partial', reason: 'only recent blocks' } } });
    const p = await scan.transaction(ETH, TXH);
    assert.equal(p.transfers.state, 'unsupported');
    assert.equal(p.transfers.data, null);
    assert.equal(p.transfers.requires, 'enable an indexer provider');
    assert.equal(p.events.state, 'partial');
    assert.deepEqual(p.events.warnings, ['only recent blocks']);
  });
  it('falha numa seção secundária não derruba a página', async () => {
    const { scan, d } = svc();
    d.failing.add('getTransfers');
    const p = await scan.transaction(ETH, TXH);
    assert.equal(p.tx.state, 'ok');
    assert.equal(p.transfers.state, 'error');
    assert.equal(p.transfers.retriable, true);
  });
  it('hash vazio ou enorme é rejeitado', async () => {
    const { scan } = svc();
    await rejects(scan.transaction(ETH, ''), 'invalid_input');
    await rejects(scan.transaction(ETH, 'x'.repeat(500)), 'invalid_input');
  });
});

describe('Scan — bloco', () => {
  it('por número, hash e latest; paginação das transações; vizinhos', async () => {
    const { scan } = svc();
    const a = await scan.block(ETH, '100', { limit: 25 });
    assert.equal(a.transactions.data!.hashes.length, 25);
    assert.equal(a.transactions.data!.total, 60);
    assert.equal((await scan.block(ETH, '100', { cursor: '50', limit: 25 })).transactions.data!.hashes.length, 10);
    assert.equal((await scan.block(ETH, BLH)).block.data!.number, '100');
    const l = await scan.block(ETH, 'latest');
    assert.equal(l.block.data!.number, '1000');
    assert.equal(a.previous, '99'); assert.equal(a.next, '101');
  });
  it('produtor só quando a fonte informa; campos específicos são escalares e truncados', async () => {
    const { scan } = svc();
    const p = await scan.block(ETH, '100');
    assert.equal(p.producer.data!.address, ADDR2);
    assert.match(p.producer.data!.role, /as reported by the node/);
    const ns = p.networkSpecific.data!;
    assert.equal(ns.size, 1234);
    assert.ok(!('nested' in ns));
    assert.ok(String(ns.extraData).length <= 201);
  });
  it('bloco inexistente → not_found', async () => { await rejects(svc().scan.block(ETH, '123456789'), 'not_found'); });
});

describe('Scan — carteira', () => {
  it('saldo, tokens e distribuição SEM fonte de preços: não calcula participação', async () => {
    const { scan } = svc();
    const p = await scan.address(ETH, ADDR.toLowerCase());
    assert.equal(p.address, ADDR);
    assert.equal(p.wallet.data!.nativeBalance!.value, '2.5');
    assert.equal(p.tokens.data!.items.length, 1);
    assert.equal(p.distribution.data!.valuation, 'unavailable');
    assert.ok(p.distribution.data!.items.every((i) => i.sharePct === null && i.usd === null));
    assert.match(p.distribution.reason!, /no price source/);
    assert.deepEqual(p.distribution.data!.composition, { native: 1, tokens: 1 });
  });
  it('com fonte de preços: participações somam ~100% e ativos sem preço são avisados', async () => {
    const prices = { id: 'test-prices', usd: async (_n: string, id: string | null) => (id === null ? { usd: '2000', asOf: 'x' } : null) };
    const { scan } = svc({}, { prices });
    const p = await scan.address(ETH, ADDR);
    const d = p.distribution.data!;
    assert.equal(d.valuation, 'priced');
    assert.equal(d.totalUsd, '5000.00');
    assert.equal(d.items.find((i) => i.asset.kind === 'native')!.sharePct, 100);
    assert.ok(p.distribution.warnings!.some((w) => /no price/.test(w)));
    assert.ok(p.distribution.warnings!.some((w) => /estimate/.test(w)));
  });
  it('histórico: filtros por status/data/bloco avisam que valem para a página carregada', async () => {
    const { scan } = svc();
    const all = await scan.history(ETH, ADDR, {});
    assert.equal(all.data!.items.length, 6);
    assert.equal(all.state, 'ok');
    const failed = await scan.history(ETH, ADDR, { status: 'failed' });
    assert.equal(failed.data!.items.length, 2);
    assert.equal(failed.state, 'partial');
    assert.ok(failed.warnings!.some((w) => /loaded page/.test(w)));
    const blk = await scan.history(ETH, ADDR, { fromBlock: '920', toBlock: '940' });
    assert.deepEqual(blk.data!.items.map((t) => t.block!.number), ['920', '930', '940']);
    const day = await scan.history(ETH, ADDR, { from: '2099-01-01' });
    assert.equal(day.data!.items.length, 0);
  });
  it('paginação por cursor do histórico', async () => {
    const { scan } = svc();
    const a = await scan.history(ETH, ADDR, { limit: 4 });
    assert.equal(a.data!.items.length, 4);
    const b = await scan.history(ETH, ADDR, { limit: 4, cursor: a.data!.nextCursor! });
    assert.equal(b.data!.items.length, 2);
    assert.equal(b.data!.nextCursor, null);
  });
  it('NFTs: devolve a seção real do adaptador; rede sem suporte → unsupported com motivo', async () => {
    const ok = await svc().scan.nfts(ETH, ADDR, {});
    assert.equal(ok.state, 'ok');
    const no = await svc({ ethCaps: { nft: { level: 'unsupported', reason: 'requires provider', requires: 'NFT provider' } } }).scan.nfts(ETH, ADDR, {});
    assert.equal(no.state, 'unsupported');
    assert.equal(no.requires, 'NFT provider');
  });
  it('endereço inválido → invalid_address; atividade entre redes consulta só redes habilitadas e informa as demais', async () => {
    const { scan } = svc();
    await rejects(scan.address(ETH, 'nao-e-endereco'), 'invalid_address');
    const a = await scan.activity(ADDR);
    assert.equal(a.networks.find((n) => n.network === ETH)!.state, 'ok');
    assert.ok(a.skipped.some((s) => /not enabled/.test(s)));
  });
  it('falha do provedor de tokens não esconde a carteira', async () => {
    const { scan, d } = svc();
    d.failing.add('getTokenBalances');
    const p = await scan.address(ETH, ADDR);
    assert.equal(p.wallet.state, 'ok');
    assert.equal(p.tokens.state, 'error');
    assert.ok(p.distribution.warnings!.some((w) => /may be missing assets/.test(w)));
  });
  it('transferências por endereço: filtro de direção na página', async () => {
    const { scan } = svc();
    assert.equal((await scan.addressTransfers(ETH, ADDR, { direction: 'out' })).data!.items.length, 1);
    assert.equal((await scan.addressTransfers(ETH, ADDR, { direction: 'in' })).data!.items.length, 0);
  });
});

describe('Scan — contrato e token', () => {
  it('sem fonte de verificação: "não verificado" explícito; ABI é a interface do padrão, rotulada', async () => {
    const { scan } = svc();
    const p = await scan.contract(ETH, TOKEN);
    assert.equal(p.verification.state, 'unverified');
    assert.equal(p.verification.data, null);
    assert.match(p.verification.reason!, /no verification source/);
    assert.equal(p.abi.state, 'partial');
    assert.equal(p.abi.data!.origin, 'detected-standard');
    assert.match(p.abi.warnings![0]!, /not verified/);
    assert.ok((p.abi.data!.abi as any[]).some((i) => i.name === 'transfer'));
    assert.equal(p.tokens.state, 'ok');
    assert.equal(p.events.data!.length, 1);
  });
  it('com fonte de verificação: código e ABI verificados; sem registro → unverified', async () => {
    const src = { id: 'sourcify-test', get: async (_n: string, a: string) => (a === TOKEN ? { verified: true as const, provider: 'sourcify-test', name: 'TetherToken', compiler: 'solc 0.4.18', license: null, matchType: 'full' as const, checkedAt: '2025-01-01T00:00:00Z', files: [{ path: 'T.sol', content: 'contract T{}' }], abi: [{ type: 'function', name: 'foo', inputs: [], outputs: [] }] } : null) };
    const { scan } = svc({}, { verification: src });
    const v = await scan.contract(ETH, TOKEN);
    assert.equal(v.verification.state, 'ok');
    assert.equal(v.abi.data!.origin, 'verified-source');
    const nv = await scan.contract(ETH, ADDR);
    assert.equal(nv.verification.state, 'unverified');
    assert.match(nv.verification.reason!, /no verified source/);
    assert.equal(nv.abi.state, 'unavailable');
    assert.equal(nv.contract.state, 'partial');
  });
  it('token: metadados, transferências e detentores marcados como indisponíveis', async () => {
    const { scan } = svc();
    const t = await scan.token(ETH, TOKEN);
    assert.equal(t.token.data!.symbol, 'USDT');
    assert.equal(t.transfers.data!.items.length, 1);
    assert.equal(t.holders.state, 'unavailable');
    assert.equal(t.seenByIndex.state, 'unavailable');
    await rejects(scan.token(ETH, '0xdead'), 'not_found');
  });
});

describe('Scan — home', () => {
  it('blocos, transações, atividade calculada da amostra e status com aviso de adaptador simulado', async () => {
    const { scan } = svc();
    const h = await scan.home(ETH);
    assert.equal(h.blocks.data!.length, 8);
    assert.equal(h.blocks.data![0]!.number, '1000');
    assert.equal(h.transactions.state, 'partial');
    assert.equal(h.transactions.data!.length, 2);
    assert.equal(h.transactions.data![0]!.hash, TXH);
    assert.equal(h.activity.data!.avgBlockTimeSeconds, 12);
    assert.equal(h.activity.data!.sampleBlocks, 8);
    assert.ok(h.activity.warnings![0]!.includes('last 8 blocks'));
    assert.equal(h.services.state, 'partial');
    assert.ok(h.services.warnings![0]!.includes('simulated'));
    assert.equal(h.networks.length, 17);
    assert.equal(h.networks.find((n) => n.networkId === 'bitcoin')!.configured, false);
  });
  it('sem rede escolhida só devolve a lista; rede não habilitada é recusada', async () => {
    const { scan } = svc();
    const h = await scan.home();
    assert.equal(h.blocks.state, 'unavailable');
    await rejects(scan.home('bitcoin'), 'not_configured');
  });
  it('cache e junção de chamadas simultâneas evitam consultas repetidas', async () => {
    const s = stub();
    const scan = new ScanService({ backend: s.backend, cache: { fastMs: 60_000, slowMs: 60_000 } });
    await Promise.all([scan.transaction(ETH, TXH), scan.transaction(ETH, TXH), scan.transaction(ETH, TXH)]);
    assert.equal(s.d.calls.getTransaction, 1);
    await scan.transaction(ETH, TXH);
    assert.equal(s.d.calls.getTransaction, 1);
  });
  it('erros não são guardados em cache (a próxima tentativa consulta de novo)', async () => {
    const s = stub();
    const scan = new ScanService({ backend: s.backend, cache: { fastMs: 60_000, slowMs: 60_000 } });
    s.d.failing.add('getTransaction');
    await rejects(scan.transaction(ETH, TXH), 'upstream_unavailable');
    s.d.failing.clear();
    assert.equal((await scan.transaction(ETH, TXH)).tx.state, 'ok');
  });
});

describe('Scan — índice próprio da Solana (PROMPT 06)', () => {
  async function solRig() {
    const c = new FakeSolana();
    c.fill(95, 300, [], (s) => (s === 150 ? [transferTx('SIG150', ALICE, BOB, 777), splTx('SPL150', ALICE, 'SrcTA', 'DstTA', BOB, MINT, '2500000', 'transferChecked')] : []));
    c.setHeads(300, 260);
    const r = makeRig({ chain: c });
    await drain(r.indexer);
    const s = stub();
    const scan = new ScanService({ backend: s.backend, localIndexes: { [SOL]: { query: new IndexQuery(r.store), indexer: r.indexer } }, cache: { fastMs: 0, slowMs: 0 } });
    return { scan, r };
  }
  it('transação que o RPC não devolve vem do índice, com finalidade, transferências e aviso de limitação', async () => {
    const { scan } = await solRig();
    const p = await scan.transaction(SOL, 'SIG150');
    const p2 = await scan.transaction(SOL, 'SPL150');
    assert.equal(p.tx.source, 'kiryat-index');
    assert.equal(p.tx.state, 'partial');
    assert.equal(p.finality!.state, 'finalized');
    assert.equal(p.tx.data!.fee!.value, '0.000005');
    assert.equal(p.tx.data!.to, null, 'destino não é inventado');
    assert.equal(p.transfers.source, 'kiryat-index');
    assert.equal(p.transfers.data!.find((t) => t.asset.kind === 'native')!.amount.value, '0.000000777');
    const spl = p2.transfers.data!.find((t) => t.asset.kind === 'token')!;
    assert.equal(spl.asset.id, MINT); assert.equal(spl.to, BOB); assert.equal(spl.amount.value, '2.5');
    assert.equal(p.events.state, 'ok');
  });
  it('home da Solana usa o índice (blocos, transações) e mostra o estado do indexador', async () => {
    const { scan } = await solRig();
    const h = await scan.home(SOL);
    assert.equal(h.blocks.source, 'kiryat-index');
    assert.equal(h.blocks.data![0]!.number, '268');
    assert.equal(h.transactions.data![0]!.hash.length > 0, true);
    assert.equal(h.services.data!.indexer!.state, 'idle');
    assert.ok(h.services.data!.indexer!.lagHeights! >= 0);
    assert.ok(h.activity.data!.avgBlockTimeSeconds !== null);
  });
  it('bloco do índice, histórico por conta com cobertura declarada e token visto', async () => {
    const { scan } = await solRig();
    const b = await scan.block(SOL, '150');
    assert.equal(b.block.source, 'kiryat-index');
    assert.equal(b.transactions.data!.total, 2);
    assert.equal(b.finality!.state, 'finalized');
    const hist = await scan.history(SOL, ALICE, {});
    assert.equal(hist.source, 'kiryat-index');
    assert.ok(hist.warnings!.some((w) => /from block 100/.test(w)));
    assert.equal(hist.data!.items.length, 2);
    const tr = await scan.addressTransfers(SOL, BOB, { fromBlock: '100', toBlock: '268' });
    assert.equal(tr.data!.items.length, 2);
    const q = await scan.search(MINT);
    assert.ok(q.tokens.some((t) => t.origin === 'index' && t.id === MINT));
  });
});
