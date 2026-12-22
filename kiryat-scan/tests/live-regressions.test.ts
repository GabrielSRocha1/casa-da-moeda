import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { base58Decode, base58Encode } from '../src/util/codecs.ts';
import { findProgramAddress, isOnCurve, metaplexMetadataAddress, parseMetaplexMetadata } from '../src/util/solana-pda.ts';
import { EndpointPool } from '../src/transport/http.ts';
import { FakeTransport, jsonRpc, makeService, RpcFail } from './helpers.ts';
import { ScanService } from '../src/index.ts';

/**
 * Regressões dos defeitos encontrados SOMENTE ao rodar contra redes reais (2026-12-22, docs/VERIFICACAO_AO_VIVO.md).
 * Os vetores marcados "mainnet" foram conferidos na cadeia real; os testes em si rodam offline.
 */
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
const TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

describe('Solana — PDA e metadados Metaplex', () => {
  it('PDA de metadados do USDC confere com a conta real da mainnet', () => {
    assert.equal(metaplexMetadataAddress(USDC), '5x38Kp4hvdomTCnCrAny4UtMUt5rQBdB6px2K1Ui45Wq'); // mainnet
    assert.equal(metaplexMetadataAddress('AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9'), 'Cy8p8ccegn6eeeDSmuHCF7gLDpRAZhKFwY8mAKSDphgd'); // mainnet
    assert.equal(metaplexMetadataAddress('não-é-base58'), null);
  });
  it('isOnCurve: chaves de carteira estão na curva; PDAs não', () => {
    assert.equal(isOnCurve(base58Decode('vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg')!), true);
    assert.equal(isOnCurve(base58Decode('5x38Kp4hvdomTCnCrAny4UtMUt5rQBdB6px2K1Ui45Wq')!), false);
    assert.equal(isOnCurve(new Uint8Array(31)), false);
    const r = findProgramAddress([Buffer.from('metadata')], 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s')!;
    assert.equal(isOnCurve(base58Decode(r.address)!), false);
    assert.equal(findProgramAddress([new Uint8Array(33)], 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s'), null); // semente > 32 bytes
  });
  const account = (mint: string, name: string, symbol: string, uri: string): Buffer => {
    const s = (v: string, pad: number): Buffer => { const b = Buffer.alloc(4 + pad); b.writeUInt32LE(pad, 0); b.write(v, 4, 'utf8'); return b; };
    return Buffer.concat([Buffer.from([4]), Buffer.alloc(32, 7), base58Decode(mint)!, s(name, 32), s(symbol, 10), s(uri, 200), Buffer.alloc(40)]);
  };
  it('parseMetaplexMetadata lê name/symbol/uri (com preenchimento \\0) e recusa conta de outro mint ou truncada', () => {
    const acc = account(USDC, 'USD Coin', 'USDC', '');
    assert.deepEqual(parseMetaplexMetadata(acc, USDC), { name: 'USD Coin', symbol: 'USDC', uri: null });
    assert.equal(parseMetaplexMetadata(acc, 'So11111111111111111111111111111111111111112'), null);
    assert.equal(parseMetaplexMetadata(acc.subarray(0, 80), USDC), null);
    assert.equal(parseMetaplexMetadata(Buffer.concat([Buffer.from([6]), acc.subarray(1)]), USDC), null);
  });
  it('getToken: SPL clássico sem extensão busca nome/símbolo na conta Metaplex; sem a conta, ficam nulos', async () => {
    const mintInfo = { context: { slot: 1 }, value: { owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data: { parsed: { type: 'mint', info: { decimals: 6, supply: '1000000' } } } } };
    const pda = metaplexMetadataAddress(USDC)!;
    const asked: string[] = [];
    const table = (withMeta: boolean) => jsonRpc({ getAccountInfo: (p: any[]) => { asked.push(`${p[0]}:${p[1].encoding}`); return p[0] === USDC ? mintInfo : withMeta ? { context: { slot: 1 }, value: { data: [account(USDC, 'USD Coin', 'USDC', 'https://x.test/m.json').toString('base64'), 'base64'] } } : { context: { slot: 1 }, value: null }; } });
    const a = await makeService('solana', table(true)).svc.getToken('solana', USDC);
    assert.equal(a.symbol, 'USDC'); assert.equal(a.name, 'USD Coin'); assert.equal(a.decimals, 6);
    assert.deepEqual((a.native as any).metadata, { source: 'metaplex-token-metadata', account: pda, uri: 'https://x.test/m.json' });
    assert.deepEqual(asked, [`${USDC}:jsonParsed`, `${pda}:base64`]);
    const b = await makeService('solana', table(false)).svc.getToken('solana', USDC);
    assert.equal(b.symbol, null); assert.equal(b.name, null); assert.equal((b.native as any).metadata, undefined);
  });
});

describe('Solana — transações v1 e transferências por token', () => {
  it('toda leitura de bloco/transação pede maxSupportedTransactionVersion ≥ 1 (a mainnet recusa 0 quando há transação v1)', async () => {
    const seen: number[] = [];
    const sig = '5'.repeat(88);
    const tx = { slot: 10, blockTime: 1, meta: { err: null, fee: 5000, preBalances: [], postBalances: [], preTokenBalances: [], postTokenBalances: [], innerInstructions: [] }, transaction: { signatures: [sig], message: { accountKeys: [], instructions: [] } }, version: 1 };
    const { svc } = makeService('solana', jsonRpc({
      getSlot: 10,
      getBlock: (p: any[]) => { seen.push(p[1].maxSupportedTransactionVersion); return { blockhash: 'h', previousBlockhash: 'p', parentSlot: 9, blockTime: 1, blockHeight: 9, signatures: [sig] }; },
      getTransaction: (p: any[]) => { seen.push(p[1].maxSupportedTransactionVersion); return tx; },
      getSignatureStatuses: { context: { slot: 10 }, value: [{ confirmationStatus: 'finalized', err: null }] },
      getSignaturesForAddress: [{ signature: sig, err: null }],
    }));
    await svc.getBlock('solana', '10');
    await svc.getTransaction('solana', sig);
    await svc.getTransfers('solana', { asset: USDC });
    assert.ok(seen.length >= 3, String(seen.length));
    assert.ok(seen.every((v) => v >= 1), seen.join(','));
  });
  it('transferências só por token usam as assinaturas do mint e filtram pelo ativo', async () => {
    const subjects: string[] = [];
    const { svc } = makeService('solana', jsonRpc({ getSignaturesForAddress: (p: any[]) => { subjects.push(p[0]); return []; } }));
    const p = await svc.getTransfers('solana', { asset: USDC });
    assert.deepEqual(subjects, [USDC]);
    assert.deepEqual(p.items, []);
  });
});

describe('EVM — transferências por token e lista de tokens', () => {
  const TOKEN = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
  const A = '0x' + '0'.repeat(24) + 'd8da6bf26964af9d7eed9e03e53415d37aa96045';
  const log = (block: number, idx: number) => ({ address: TOKEN, topics: [TOPIC, A, A], data: '0x' + '0'.repeat(63) + '1', blockNumber: '0x' + block.toString(16), blockHash: '0x' + 'b'.repeat(64), transactionHash: '0x' + 'c'.repeat(64), logIndex: '0x' + idx.toString(16) });
  const base = { eth_blockNumber: '0x2710', eth_getBlockByNumber: { number: '0x2710', hash: '0x' + 'b'.repeat(64), parentHash: '0x' + '0'.repeat(64), timestamp: '0x1', transactions: [] }, eth_call: '0x' + '0'.repeat(63) + '6' };
  it('sem endereço: lê os eventos do contrato, mais recentes primeiro, e encolhe a janela quando o nó recusa', async () => {
    const spans: number[] = [];
    const { svc } = makeService('ethereum', jsonRpc({ ...base, eth_getLogs: (p: any[]) => {
      const f = p[0]; assert.equal(f.address, TOKEN); assert.deepEqual(f.topics, [TOPIC]);
      const span = Number(BigInt(f.toBlock) - BigInt(f.fromBlock)) + 1; spans.push(span);
      if (span > 32) return new RpcFail(-32005, 'query returned more than 10000 results');
      return [log(9990, 1), log(10000, 3), log(10000, 7)];
    } }));
    const p = await svc.getTransfers('ethereum', { asset: TOKEN, limit: 2 });
    assert.deepEqual(spans, [2000, 256, 32]);
    assert.deepEqual(p.items.map((t) => `${t.block?.number}:${t.index}`), ['10000:7', '10000:3']);
    assert.equal(p.nextCursor, null);
    assert.ok(p.warnings.some((w) => /scanned blocks 9969\.\.10000/.test(w)), p.warnings.join('|'));
  });
  it('sem endereço e sem nenhuma janela aceita: propaga o erro do nó (não devolve lista vazia inventada)', async () => {
    const { svc } = makeService('ethereum', jsonRpc({ ...base, eth_getLogs: new RpcFail(-32005, 'limit exceeded') }));
    await assert.rejects(svc.getTransfers('ethereum', { asset: TOKEN }), /limit exceeded/);
  });
  it('consulta sem txHash, endereço, ativo ou bloco continua recusada', async () => {
    const { svc } = makeService('ethereum', jsonRpc(base));
    await assert.rejects(svc.getTransfers('ethereum', {}), /provide txHash, address, asset or blockNumber/);
  });
});

describe('Transporte — 429 sem Retry-After', () => {
  const mk = (statuses: number[], headers: Record<string, string> = {}) => {
    const sleeps: number[] = []; let i = 0;
    const tx = new FakeTransport(() => { const s = statuses[Math.min(i++, statuses.length - 1)]!; return { status: s, json: { ok: s === 200 }, headers: s === 429 ? headers : {} }; });
    const pool = new EndpointPool([{ url: 'https://node.test' }], tx, { sleep: async (ms) => { sleeps.push(ms); } });
    return { pool, sleeps, tx };
  };
  it('recua 1,2 s e 2,4 s e então consegue', async () => {
    const { pool, sleeps, tx } = mk([429, 429, 200]);
    assert.deepEqual((await pool.json('GET', '/x')).json, { ok: true });
    assert.deepEqual(sleeps, [1200, 2400]); assert.equal(tx.calls.length, 3);
  });
  it('desiste após 2 novas tentativas com rate_limited (retriable)', async () => {
    const { pool, tx } = mk([429]);
    await assert.rejects(pool.json('GET', '/x'), (e: any) => e.code === 'rate_limited' && e.retriable === true);
    assert.equal(tx.calls.length, 3);
  });
  it('Retry-After acima do limite não espera nem insiste', async () => {
    const { pool, sleeps, tx } = mk([429], { 'retry-after': '120' });
    await assert.rejects(pool.json('GET', '/x'), (e: any) => e.code === 'rate_limited');
    assert.deepEqual(sleeps, []); assert.equal(tx.calls.length, 1);
  });
  it('Retry-After curto é respeitado', async () => {
    const { pool, sleeps } = mk([429, 200], { 'retry-after': '2' });
    await pool.json('GET', '/x');
    assert.deepEqual(sleeps, [2000]);
  });
});

describe('base58 de apoio', () => { it('ida e volta', () => assert.equal(base58Encode(base58Decode(USDC)!), USDC)); });

describe('Scan — ordem das redes definida pelo operador', () => {
  it('networkOrder vem primeiro (na ordem dada); as demais mantêm a ordem do catálogo', () => {
    const { svc } = makeService('solana', jsonRpc({}));
    const ids = new ScanService({ backend: svc, networkOrder: ['solana', 'bitcoin', 'rede-inexistente'] }).networks().map((n) => n.networkId);
    assert.deepEqual(ids.slice(0, 4), ['solana', 'bitcoin', 'ethereum', 'bnb-chain']);
    assert.equal(ids.length, 17);
    const plain = new ScanService({ backend: svc }).networks().map((n) => n.networkId);
    assert.equal(plain[0], 'ethereum');
  });
  it('onlyConfigured: só as redes configuradas aparecem na lista e na busca', async () => {
    const { svc } = makeService('solana', jsonRpc({}));
    const scan = new ScanService({ backend: svc, onlyConfigured: true });
    assert.deepEqual(scan.networks().map((n) => n.networkId), ['solana']);
    const r = await scan.search('ethereum', { resolve: false });
    assert.deepEqual(r.networks, []);
    assert.ok(!r.tokens.some((t) => t.network !== 'solana'));
    assert.equal((await scan.search('solana', { resolve: false })).networks.length, 1);
  });
});

describe('Scan — busca por mint (Solana)', () => {
  const acc = (data: unknown) => ({ context: { slot: 1 }, value: { lamports: 1461600, executable: false, owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', data } });
  it('mint leva à página do token; carteira comum continua indo para endereço', async () => {
    const WALLET = 'vines1vzrYbzLMRdu58ou5XTby4qAqVRLmqo36NKPTg';
    const { svc } = makeService('solana', jsonRpc({ getAccountInfo: (p: any[]) => p[0] === USDC
      ? acc({ program: 'spl-token', parsed: { type: 'mint', info: { decimals: 6, supply: '1' } } })
      : { context: { slot: 1 }, value: { lamports: 5, executable: false, owner: '11111111111111111111111111111111', data: ['', 'base64'] } } }));
    const scan = new ScanService({ backend: svc, onlyConfigured: true });
    const t = (await scan.search(USDC, { resolve: true })).interpretations;
    assert.equal(t.length, 1);
    assert.deepEqual([t[0]!.kind, t[0]!.href, t[0]!.exists], ['token', '/n/solana/token/' + USDC, true]);
    const w = (await scan.search(WALLET, { resolve: true })).interpretations;
    assert.deepEqual([w[0]!.kind, w[0]!.href], ['address', '/n/solana/address/' + WALLET]);
  });
  it('conta de token (não é mint) não vira página de token', async () => {
    const { svc } = makeService('solana', jsonRpc({ getAccountInfo: acc({ program: 'spl-token', parsed: { type: 'account', info: {} } }) }));
    const r = (await new ScanService({ backend: svc }).search(USDC, { network: 'solana', resolve: true })).interpretations;
    assert.equal(r[0]!.kind, 'address');
  });
});
