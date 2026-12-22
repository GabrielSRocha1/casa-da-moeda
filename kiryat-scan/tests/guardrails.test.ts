import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createChainIntelligence, DEFAULT_NETWORKS, ChainIntelligence } from '../src/index.ts';
import { FakeTransport, jsonRpc, makeService, rejects, RpcFail } from './helpers.ts';

const root = fileURLToPath(new URL('..', import.meta.url)); // .pathname quebra no Windows (/C:/…)
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const src = walk(join(root, 'src')).filter((f) => f.endsWith('.ts'));

describe('Guardrails (regras permanentes 8, 10, 11, 14, 24)', () => {
  it('regra 14: zero dependências de execução', () => {
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.dependencies, undefined);
    for (const f of src) assert.ok(!/from\s+['"](?!\.\.?\/|node:)/.test(readFileSync(f, 'utf8')), `import externo em ${f}`);
  });
  it('regra 10: nenhum código de escrita — sem envio, assinatura, broadcast ou chaves (exceto a camada de carteiras, ver abaixo)', () => {
    const banned = /sendRawTransaction|eth_sendRawTransaction|sendTransaction|signTransaction|signMessage|submitExtrinsic|author_submit|broadcast|privateKey|private_key|mnemonic|seedPhrase|seed_phrase|\bsubmit\b|eth_sign\b|personal_sign/;
    // config.ts contém a lista de NOMES de campo que o validador RECUSA na configuração (detector de segredos): só essa linha é isenta.
    // src/wallet/ é a ÚNICA exceção (PROMPT 11): ela precisa NOMEAR os métodos que PEDEM assinatura à carteira do usuário. Lá valem as regras estritas do bloco seguinte.
    for (const f of src.filter((x) => !/[\\/]src[\\/]wallet[\\/]/.test(x))) assert.doesNotMatch(readFileSync(f, 'utf8').split('\n').filter((l) => !(f.endsWith('providers/config.ts') && l.startsWith('const FORBIDDEN_KEY'))).join('\n'), banned, f);
  });
  it('regra 10: a API pública do serviço só tem consultas e monitoramento', () => {
    const names = Object.getOwnPropertyNames(ChainIntelligence.prototype).filter((n) => !n.startsWith('_') && n !== 'constructor');
    assert.deepEqual(names.filter((n) => /^(send|sign|submit|broadcast|transfer|approve|swap|mint|burn|withdraw|deposit|create|set|delete)/i.test(n)), []);
  });
  it('regra 10: o transporte só emite GET e POST de consulta — nenhum método JSON-RPC de escrita é chamado nos adaptadores', () => {
    const calls: string[] = [];
    const evmish = jsonRpc({ eth_chainId: '0x1', eth_blockNumber: '0x64', eth_getBlockByNumber: { number: '0x64', hash: '0x' + '1'.repeat(64), parentHash: '0x' + '0'.repeat(64), timestamp: '0x1', transactions: [] }, eth_gasPrice: '0x1', eth_feeHistory: { oldestBlock: '0x1', baseFeePerGas: ['0x1', '0x1'], reward: [['0x1', '0x1', '0x1']] } });
    const { svc } = makeService('ethereum', (r) => { calls.push(r.body?.method ?? r.path); return evmish(r); });
    return Promise.all([svc.getBlock('ethereum'), svc.getFees('ethereum')]).then(() => {
      assert.ok(calls.length > 0);
      assert.ok(calls.every((m) => /^(eth_(chainId|blockNumber|getBlockBy|gasPrice|feeHistory|getBalance|getCode|getLogs|call|getTransaction|getStorageAt)|\/)/.test(m)), calls.join(','));
    });
  });
  it('regra 8: sem URLs de nó ou segredos embutidos no código-fonte', () => {
    // segredos: proibidos em TODO o código. URLs de nó: proibidas no núcleo; os módulos de fornecedores só podem trazer
    // a URL base/documentação pública do próprio fornecedor (https, sem chave) e o painel só comparações de origem.
    const urlOk = /[\\/]src[\\/](providers[\\/]modules|admin)[\\/]/;
    for (const f of src) {
      const text = readFileSync(f, 'utf8');
      assert.doesNotMatch(text, /api[_-]?key\s*[:=]\s*['"]\w|Bearer\s+\w{8,}/i, f);
      if (!urlOk.test(f)) assert.doesNotMatch(text, /https?:\/\//i, f);
      else for (const m of text.matchAll(/https?:\/\/[^\s'"`)]+/gi)) assert.doesNotMatch(m[0], /@|[?&](key|token|api)/i, `${f}: ${m[0]}`);
    }
    assert.ok(DEFAULT_NETWORKS.every((d) => !('endpoints' in d)));
  });
  it('regra 8: erros e avisos não vazam credenciais da URL nem cabeçalhos', async () => {
    const secret = 'SEGREDO-123';
    const tx = new FakeTransport(() => ({ status: 500, text: 'boom' }));
    const svc = createChainIntelligence({ networks: [{ networkId: 'ethereum', endpoints: [{ url: `https://node.test/v2/${secret}`, headers: { 'x-api-key': secret } }], skipIdentityCheck: true }], transport: tx, sleep: async () => {} });
    try { await svc.getBlock('ethereum'); assert.fail('deveria falhar'); } catch (e: any) {
      const dump = JSON.stringify({ m: e.message, d: e.details, s: String(e.stack).split('\n')[0], n: svc.listNetworks() });
      assert.doesNotMatch(dump, new RegExp(secret));
    }
  });
  it('regra 8: URL com usuário:senha é recusada na configuração', () => {
    assert.throws(() => createChainIntelligence({ networks: [{ networkId: 'ethereum', endpoints: [{ url: 'https://user:pass@node.test' }] }], transport: new FakeTransport(() => undefined) }));
  });
  it('regra 24: dados inesperados do nó viram data_inconsistent, nunca valor inventado', async () => {
    const { svc } = makeService('ethereum', jsonRpc({ eth_chainId: '0x1', eth_blockNumber: '0x64', eth_getBlockByNumber: 'lixo' }));
    await rejects(svc.getBlock('ethereum'), 'data_inconsistent');
  });
  it('regra 24: erro RPC do nó nunca é tratado como "não encontrado" por engano', async () => {
    const { svc } = makeService('ethereum', jsonRpc({ eth_chainId: '0x1', eth_blockNumber: '0x64', eth_getBlockByNumber: new RpcFail(-32000, 'internal error') }));
    await rejects(svc.getBlock('ethereum', { number: '5' }), 'upstream_error');
  });
  it('entradas maliciosas ou absurdas são recusadas antes de qualquer chamada de rede', async () => {
    const { svc, tx } = makeService('ethereum', () => undefined);
    await rejects(svc.getTransaction('ethereum', '0x' + 'z'.repeat(64)), 'invalid_hash');
    await rejects(svc.getWallet('ethereum', "0x'; DROP TABLE"), 'invalid_address');
    await rejects(svc.getBlock('ethereum', { number: '-1' }), 'invalid_input');
    await rejects(makeService('stellar', () => undefined).svc.getHistory('stellar', 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7', { limit: 100000 }), 'invalid_input');
    await rejects(svc.getBlock('rede-inexistente'), 'not_found');
    assert.equal(tx.calls.length, 0);
  });
});
