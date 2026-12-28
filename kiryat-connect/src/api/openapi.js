// Descrição pública da API. Uma tabela só alimenta o OpenAPI (/v1/openapi.json), a página /v1/docs e o teste que
// confere se toda rota documentada responde. Rota nova entra aqui ou o teste falha.

const MINT = { name: 'mint', in: 'path', required: true, description: 'Endereço do mint do token na Solana (base58).', schema: { type: 'string', pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$' } };
const VERIFICATION = { name: 'verification', in: 'query', description: 'Só tokens neste estado de verificação no Kiryat Ident. Quem integra deve usar `verified`.', schema: { type: 'string', enum: ['verified', 'unverified', 'unavailable'] } };
const PATH = { name: 'emissionPath', in: 'query', description: 'Só tokens deste caminho de emissão.', schema: { type: 'string', enum: ['vault', 'issuer_pool'] } };
const LIMIT = (max, def) => ({ name: 'limit', in: 'query', description: `Tamanho da página, 1 a ${max} (padrão ${def}).`, schema: { type: 'integer', minimum: 1, maximum: max, default: def } });
const FORMAT = { name: 'format', in: 'query', description: '`json` (padrão: o número como JSON) ou `text` (texto puro).', schema: { type: 'string', enum: ['json', 'text'], default: 'json' } };
const CURSOR = { name: 'cursor', in: 'query', description: 'Valor de `nextCursor` da página anterior.', schema: { type: 'string' } };

/** tag, caminho, resumo, descrição, parâmetros, tipo de resposta (padrão: json com envelope) */
export const ROUTES = [
  ['registry', '/v1/tokens', 'Lista de tokens', 'Tokens emitidos pelo programa da Kiryat Bit, detectados na rede. Qualquer pessoa pode criar um token pelo programa: use `verification=verified` para ficar só com os verificados no Kiryat Ident.', [VERIFICATION, PATH, LIMIT(200, 50), CURSOR]],
  ['registry', '/v1/registry', 'Registro completo (JSON)', 'Todos os tokens do registro num documento só.', [VERIFICATION, PATH]],
  ['registry', '/v1/registry.csv', 'Registro completo (CSV)', 'O mesmo registro em CSV. Texto vindo da rede é neutralizado para não virar fórmula em planilha.', [VERIFICATION, PATH], 'text/csv'],
  ['registry', '/v1/registry/mints.txt', 'Lista de mints', 'Um endereço de mint por linha.', [VERIFICATION, PATH], 'text/plain'],
  ['token', '/v1/tokens/{mint}', 'Token', 'Dados de registro de um token: padrão, casas decimais, caminho de emissão, moeda de reserva, preço de emissão, taxas e verificação.', [MINT]],
  ['token', '/v1/tokens/{mint}/identity', 'Identidade', 'Nome, símbolo, logo e site declarados no Kiryat Ident, metadado gravado na rede e situação do emissor. Verificação técnica; não é certificação jurídica.', [MINT]],
  ['token', '/v1/tokens/{mint}/contracts', 'Contratos', 'Programa, conta do cofre, contas de tokens e de reserva, conferidas contra os endereços derivados do programa.', [MINT]],
  ['price', '/v1/tokens/{mint}/price', 'Preço', 'Valor declarado pelo emissor (`issuer_reference_price`), valor líquido de resgate, preço que o contrato pratica, cobertura e preço de mercado. Saem sempre juntos; são grandezas diferentes e nenhuma garante as outras. Sem leitura da rede a rota responde 503.', [MINT]],
  ['price', '/v1/tokens/{mint}/price/history', 'Histórico de preço', 'Leituras da rede guardadas por este serviço, da mais nova para a mais velha. Começa quando o serviço entrou no ar; nenhum ponto é estimado.', [MINT, { name: 'from', in: 'query', description: 'Início (data e hora ISO 8601).', schema: { type: 'string', format: 'date-time' } }, { name: 'to', in: 'query', description: 'Fim (data e hora ISO 8601).', schema: { type: 'string', format: 'date-time' } }, LIMIT(1000, 200)]],
  ['price', '/v1/market/prices', 'Preços em lote', 'Preço do contrato, resgate líquido, cobertura, circulante e reserva de vários tokens, numa leitura só da rede. Na moeda de reserva de cada token; não é preço de mercado.', [VERIFICATION, PATH, LIMIT(100, 50), CURSOR]],
  ['price', '/v1/market/overview', 'Visão geral', 'Quantidade de tokens por verificação e caminho, tokens com cobertura abaixo de 100% e soma das reservas por moeda de reserva (sem conversão para dólar).', [VERIFICATION, PATH]],
  ['supply', '/v1/tokens/{mint}/supply', 'Supply', 'Supply total, estoque guardado no contrato e circulante, lidos na rede, com conferência contra o Kiryat Scan.', [MINT]],
  ['supply', '/v1/tokens/{mint}/supply/circulating', 'Circulante (um número)', 'Só o circulante, como um número decimal já com as casas do token, sem envelope: é o formato que formulários de agregadores pedem para o endereço de supply. Mesma leitura da rede da rota `circulation`. Os cabeçalhos `x-kiryat-as-of` e `x-kiryat-stale` informam a hora e se a leitura é antiga. Sem leitura da rede a resposta é 503, nunca um número.', [MINT, FORMAT], 'application/json-number'],
  ['supply', '/v1/tokens/{mint}/supply/total', 'Supply total (um número)', 'Só o supply total do mint, no mesmo formato de `supply/circulating`.', [MINT, FORMAT], 'application/json-number'],
  ['supply', '/v1/tokens/{mint}/circulation', 'Circulante', 'Só o circulante, com o método e as limitações.', [MINT]],
  ['reserves', '/v1/tokens/{mint}/reserves', 'Reservas', 'Saldo da conta de reserva na rede, cobertura e situação do relatório de reservas. Não inclui reserva fora da rede.', [MINT]],
  ['reserves', '/v1/tokens/{mint}/proof-of-reserves', 'Relatório de reservas', 'Relatório publicado e assinado pelo emissor no Kiryat Ident. Sem relatório, `report` vem null.', [MINT]],
  ['market', '/v1/tokens/{mint}/liquidity', 'Liquidez', 'Compra e recompra pelo contrato do emissor e liquidez de negociação em pools conferidos pelo Kiryat Scan. São coisas diferentes.', [MINT]],
  ['market', '/v1/tokens/{mint}/pools', 'Pools', 'Pool de emissão (contrato) e pools de negociação conferidos pelo Kiryat Scan.', [MINT]],
  ['market', '/v1/tokens/{mint}/volume', 'Volume', 'Volume de 24 horas observado pelo Kiryat Scan. `null` com o motivo quando não há negociação conferida.', [MINT]],
  ['market', '/v1/tokens/{mint}/transactions', 'Transações', 'Primeira página do índice de transações do Kiryat Scan. `available: false` quando o token não é indexado.', [MINT]],
  ['market', '/v1/tokens/{mint}/market-activity', 'Atividade de mercado', 'Estado do mercado, preço de mercado, volume e disponibilidade de negociações, num resumo.', [MINT]],
  ['security', '/v1/tokens/{mint}/security', 'Segurança', 'Fatos lidos na rede: autoridades do mint, extensões Token-2022, se o programa é atualizável, regras de taxa e pausa. Não é auditoria nem nota de risco. Carteiras administradoras aparecem mascaradas (6 caracteres do meio do endereço).', [MINT]],
  ['security', '/v1/tokens/{mint}/authorities', 'Autoridades', 'Autoridades de emissão e de congelamento do mint e presença de administradores do contrato.', [MINT]],
  ['system', '/v1/system/status', 'Estado do serviço', 'Estado do registro, da última varredura e de cada fonte.', []],
  ['system', '/v1/openapi.json', 'OpenAPI', 'Esta especificação.', [], 'application/json-plain'],
  ['system', '/v1/docs', 'Documentação', 'Página de documentação.', [], 'text/html'],
  ['system', '/health', 'Saúde', 'O processo está no ar.', [], 'application/json-plain'],
].map(([tag, path, summary, description, parameters, type]) => ({ tag, path, summary, description, parameters, type: type ?? 'application/json' }));

const SOURCE = { type: 'object', properties: { id: { type: 'string' }, route: { type: ['string', 'null'] }, asOf: { type: ['string', 'null'], format: 'date-time' }, slot: { type: ['integer', 'null'] }, state: { type: 'string', enum: ['ok', 'stale', 'partial', 'unavailable'] }, reason: { type: 'string' } }, required: ['id', 'state'] };
const ERROR = { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' } }, required: ['code', 'message'] } }, required: ['error'] };
const ENVELOPE = {
  type: 'object', required: ['data', 'meta'],
  properties: {
    data: { type: 'object', description: 'Conteúdo da rota. Valores e quantidades em texto decimal. Campos com valor trazem `origin`: onchain, computed, declared, observed ou contract_source.' },
    token: { type: 'object', properties: { network: { type: 'string' }, cluster: { type: 'string' }, mint: { type: 'string' }, emissionPath: { type: 'string', enum: ['vault', 'issuer_pool'] } } },
    meta: {
      type: 'object', required: ['generatedAt', 'stale', 'sources'],
      properties: {
        generatedAt: { type: 'string', format: 'date-time' }, verification: { type: 'string', enum: ['verified', 'unverified', 'unavailable'] },
        stale: { type: 'boolean', description: 'true quando alguma fonte respondeu com dado antigo.' }, sources: { type: 'array', items: { $ref: '#/components/schemas/Source' } },
        unavailable: { type: 'array', description: 'Campos que vieram null, com o motivo. Nenhum valor é inventado para preenchê-los.', items: { type: 'object', properties: { field: { type: 'string' }, reason: { type: 'string' } } } },
      },
    },
  },
};
const HEADERS = {
  'RateLimit-Limit': { description: 'Pedidos permitidos por minuto para este cliente.', schema: { type: 'integer' } },
  'RateLimit-Remaining': { description: 'Pedidos restantes na janela atual.', schema: { type: 'integer' } },
  'RateLimit-Reset': { description: 'Segundos até a janela recomeçar.', schema: { type: 'integer' } },
};
const err = (description) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });

/** @param {{ cluster?: string, serverUrl?: string }} o */
export function openApiSpec(o = {}) {
  const paths = {};
  for (const r of ROUTES) {
    const perToken = r.path.includes('{mint}'), data = r.type === 'application/json';
    const ok = data ? { 'application/json': { schema: { $ref: '#/components/schemas/Envelope' } } } : r.type === 'application/json-number' ? { 'application/json': { schema: { type: 'number', description: 'Número decimal escrito por extenso, sem notação científica.' } }, 'text/plain': { schema: { type: 'string' } } } : r.type === 'application/json-plain' ? { 'application/json': { schema: { type: 'object' } } } : { [r.type]: { schema: { type: 'string' } } };
    paths[r.path] = {
      get: {
        tags: [r.tag], summary: r.summary, description: r.description, operationId: 'get' + r.path.replace(/^\/v1\//, '').replace(/[{}]/g, '').split(/[/.-]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(''),
        parameters: r.parameters, security: [{}, { ApiKey: [] }],
        responses: {
          200: { description: 'Resposta.', headers: HEADERS, content: ok },
          ...(r.parameters.length ? { 400: err('Parâmetro inválido.') } : {}),
          401: err('Chave de API inválida. Sem chave o acesso é anônimo.'),
          ...(perToken ? { 404: err('Token fora do registro: não foi emitido pelo programa da Kiryat Bit nesta rede.') } : {}),
          429: err('Limite de uso excedido. Veja o cabeçalho Retry-After.'),
          ...(perToken && data ? { 503: err('Leitura da rede indisponível. Nenhum valor é publicado sem ela.') } : {}),
        },
      },
    };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Kiryat Global Connect', version: '1',
      description: 'API pública, somente de leitura, dos dados oficiais dos tokens emitidos pela Kiryat Bit na Solana: registro, identidade, preço de referência, supply, reservas, liquidez, atividade de mercado e segurança.\n\nSó aceita GET. Não assina transação, não recebe chave privada e não altera nenhum dado.\n\nTodo número foi lido na rede, calculado a partir dela, declarado pelo emissor ou observado em mercado, e a resposta diz qual. O que não pôde ser verificado vem null, com o motivo em `meta.unavailable`.',
    },
    servers: [{ url: o.serverUrl ?? 'https://api.kiryatbit.com', description: `Solana ${o.cluster ?? 'mainnet-beta'}` }],
    tags: [
      { name: 'registry', description: 'Registro de tokens' }, { name: 'token', description: 'Dados de um token' }, { name: 'price', description: 'Preço de referência, resgate e cobertura' },
      { name: 'supply', description: 'Supply e circulação' }, { name: 'reserves', description: 'Reservas' }, { name: 'market', description: 'Liquidez e atividade de mercado' },
      { name: 'security', description: 'Segurança e autoridades' }, { name: 'system', description: 'Serviço' },
    ],
    paths,
    components: {
      securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'x-api-key', description: 'Opcional. Nenhuma rota exige chave. Uma chave válida tem limite de uso próprio; uma chave inválida é recusada com 401.' } },
      schemas: { Envelope: ENVELOPE, Source: SOURCE, Error: ERROR },
    },
  };
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Página de documentação: HTML estático, sem script e sem recurso externo. */
export function docsPage(o = {}) {
  const spec = openApiSpec(o);
  const groups = spec.tags.map((t) => {
    const rows = ROUTES.filter((r) => r.tag === t.name).map((r) => `<tr><td><code>GET ${esc(r.path)}</code>${r.parameters.filter((p) => p.in === 'query').length ? `<br><small>${r.parameters.filter((p) => p.in === 'query').map((p) => esc(p.name)).join(', ')}</small>` : ''}</td><td><b>${esc(r.summary)}</b><br>${esc(r.description).replace(/`([^`]+)`/g, '<code>$1</code>')}</td></tr>`).join('');
    return `<h2>${esc(t.description)}</h2><table>${rows}</table>`;
  }).join('');
  return `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Kiryat Global Connect — API</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:980px;margin:2rem auto;padding:0 1rem;color:#1a1a1a}h1{margin-bottom:.2rem}h2{margin-top:2rem;font-size:1.1rem}table{width:100%;border-collapse:collapse}td{vertical-align:top;padding:.5rem .6rem;border-top:1px solid #ddd}td:first-child{width:40%}code{font:13px ui-monospace,monospace;background:#f3f3f3;padding:.1rem .3rem;border-radius:3px}small{color:#666}li{margin:.3rem 0}@media(prefers-color-scheme:dark){body{background:#111;color:#e6e6e6}td{border-color:#333}code{background:#222}small{color:#999}}</style></head><body>
<h1>Kiryat Global Connect</h1><p>API pública, somente de leitura, dos tokens emitidos pela Kiryat Bit na Solana (${esc(o.cluster ?? 'mainnet-beta')}). Especificação: <a href="/v1/openapi.json"><code>/v1/openapi.json</code></a>.</p>
<h2>Como ler as respostas</h2><ul>
<li>Toda resposta JSON tem <code>data</code> e <code>meta</code>. Valores e quantidades vêm em texto decimal.</li>
<li><code>origin</code> diz de onde veio cada valor: <code>onchain</code> (lido na rede), <code>computed</code> (calculado a partir da rede), <code>declared</code> (informado pelo emissor), <code>observed</code> (visto em mercado), <code>contract_source</code> (regra do código do contrato).</li>
<li><code>meta.sources</code> lista as fontes usadas, com horário e estado. <code>meta.stale</code> avisa quando o dado é antigo.</li>
<li><code>meta.unavailable</code> lista os campos que vieram <code>null</code> e o motivo. Nenhum valor é inventado.</li>
<li><code>verification</code>: só <code>verified</code> indica token verificado no Kiryat Ident. Qualquer pessoa pode criar um token pelo programa; filtre por <code>verification=verified</code>.</li>
<li>O valor declarado pelo emissor não é preço de mercado nem garantia de resgate. Ele sai sempre ao lado do valor líquido de resgate e da cobertura.</li>
</ul>
<h2>Acesso</h2><ul><li>Só <code>GET</code>. Nenhuma rota exige chave.</li><li>Limite de uso por IP; os cabeçalhos <code>RateLimit-*</code> mostram o saldo. Acima do limite: <code>429</code> com <code>Retry-After</code>.</li><li>Parceiros com chave enviam <code>x-api-key</code> e têm limite próprio.</li></ul>
${groups}</body></html>`;
}
