/** Documento OpenAPI 3.1 da Kiryat Global Data API. Servido em /v1/openapi.json e exportado para docs/. */
const str = { type: ['string', 'null'] } as const;
const STATUS = ['COVERED', 'UNDERCOVERED', 'NO_CIRCULATION', 'UNVERIFIED', 'STALE', 'UNAVAILABLE'];
const mint = { name: 'mint', in: 'path', required: true, schema: { type: 'string', pattern: '^[1-9A-HJ-NP-Za-km-z]{32,44}$' }, description: 'Endereço do mint na Solana.' };
const err = (description: string) => ({ description, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } });
const ok = (description: string, schema: unknown, type = 'application/json') => ({
  description, headers: { ETag: { schema: { type: 'string' } }, 'Cache-Control': { schema: { type: 'string' } }, 'X-Request-Id': { schema: { type: 'string' } }, 'X-RateLimit-Limit': { schema: { type: 'integer' } }, 'X-RateLimit-Remaining': { schema: { type: 'integer' } }, 'X-RateLimit-Reset': { schema: { type: 'integer', description: 'segundos até a janela reiniciar' } } },
  content: { [type]: { schema } },
});
const common = { '304': { description: 'O cliente já tem esta versão (If-None-Match).' }, '308': { description: 'Requisição sem TLS: redirecionada para HTTPS.' }, '401': err('Chave inválida ou revogada.'), '405': err('Método não permitido.'), '429': err('Limite de requisições excedido (ver Retry-After).'), '500': err('Erro interno.') };
const tokenErrors = { ...common, '400': err('Mint inválido.'), '404': err('Mint não acompanhado.') };
const read = (summary: string, description: string, schema: unknown, extra: Record<string, unknown> = {}, params: unknown[] = [mint]) => ({
  get: { tags: ['Dados'], summary, description, parameters: params, security: [{}, { ApiKey: [] }], responses: { '200': ok('OK', schema), ...(params.length ? tokenErrors : common), ...extra } },
});

export function buildOpenApi(o: { publicUrl: string }): Record<string, unknown> {
  const base = `${(o.publicUrl || 'https://{KIRYAT_API_URL}').replace(/\/+$/, '')}/v1`;
  return {
    openapi: '3.1.0',
    info: {
      title: 'Kiryat Global Data API', version: '1.0.0',
      description: [
        'Supply, travado, circulante, reserva e cobertura dos tokens Kiryat, lidos direto das contas on-chain do cofre na Solana.',
        'Fonte única: a própria rede. Nenhum agregador, oráculo ou provedor de terceiros é consultado.',
        'Todo valor numérico é string. `null` significa "sem dado confiável": nunca zero, nunca um valor presumido.',
        '`redemptionValueUsd` só vale "1.00" com status COVERED (cobertura ≥ 100% e resgate de 1 token por 1 dólar). Nos cofres atuais a venda desconta taxa, então o campo é `null`.',
        'A API não assina, não cunha e não movimenta ativos.',
      ].join('\n\n'),
    },
    servers: [{ url: base }],
    tags: [{ name: 'Dados' }, { name: 'Operação' }, { name: 'Webhooks' }],
    paths: {
      '/tokens': read('Lista os tokens acompanhados', 'Um objeto por token, no mesmo formato de /tokens/{mint}.', { type: 'object', required: ['network', 'count', 'tokens'], properties: { network: { type: 'string' }, count: { type: 'integer' }, tokens: { type: 'array', items: { $ref: '#/components/schemas/Token' } } } }, {}, []),
      '/tokens/{mint}': read('Dados globais de um token', 'Supply, travado, disponível, circulante, reserva, cobertura, status e as contas que provam cada número.', { $ref: '#/components/schemas/Token' }),
      '/tokens/{mint}/price': read('Valor de resgate e preço do contrato', '`redemptionValueUsd` segue a regra de 1 dólar. `vaultPrice` é o preço que o contrato do cofre aplica (política on-chain), não cotação de mercado.', { $ref: '#/components/schemas/Price' }),
      '/tokens/{mint}/supply': read('Supply de um token', 'circulating = totalSupply − lockedInPool. Inclui os inteiros em unidades mínimas.', { $ref: '#/components/schemas/Supply' }),
      '/tokens/{mint}/reserves': read('Reserva e cobertura', 'Somente a reserva on-chain em USDC/USDT oficial controlada pelo contrato. Saldo bancário não entra.', { $ref: '#/components/schemas/Reserves' }),
      '/tokens/{mint}/identity': read('Fatos de identidade lidos da rede', 'Nome, símbolo, programa do token e autoridades. Não é selo de verificação: a verificação do emissor é do Kiryat Ident.', { $ref: '#/components/schemas/Identity' }),
      '/tokens/{mint}/history': read('Histórico das mudanças', 'Uma entrada por mudança de valor ou de status, da mais recente para a mais antiga.', { $ref: '#/components/schemas/History' }, {}, [mint, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } }, { name: 'before', in: 'query', schema: { type: 'string', format: 'date-time' }, description: 'Use o `nextBefore` da página anterior.' }]),
      '/supply/{mint}/total': { get: { tags: ['Dados'], summary: 'Supply total em texto puro', parameters: [mint], security: [{}, { ApiKey: [] }], responses: { '200': ok('Número decimal, sem mais nada.', { type: 'string', examples: ['18000000000000.000000'] }, 'text/plain'), ...tokenErrors, '503': err('Sem dado atual (vencido ou indisponível). Nunca é devolvido um número vencido.') } } },
      '/supply/{mint}/circulating': { get: { tags: ['Dados'], summary: 'Supply em circulação em texto puro', parameters: [mint], security: [{}, { ApiKey: [] }], responses: { '200': ok('Número decimal, sem mais nada.', { type: 'string', examples: ['4.900000'] }, 'text/plain'), ...tokenErrors, '503': err('Sem dado atual (vencido ou indisponível).') } } },
      '/tokenlist.json': read('Lista de tokens no formato de token list', 'chainId 101 = mainnet, 103 = devnet.', { type: 'object', required: ['name', 'timestamp', 'version', 'tokens'], properties: { name: { type: 'string' }, timestamp: { type: 'string', format: 'date-time' }, version: { type: 'object' }, tokens: { type: 'array', items: { type: 'object', required: ['chainId', 'address', 'symbol', 'name', 'decimals'], properties: { chainId: { type: 'integer' }, address: { type: 'string' }, symbol: { type: 'string' }, name: { type: 'string' }, decimals: { type: 'integer' }, logoURI: { type: 'string' } } } } } }, {}, []),
      '/health': { get: { tags: ['Operação'], summary: 'O serviço está no ar', security: [{}], responses: { '200': { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { status: { const: 'ok' } } } } } } } } },
      '/status': { get: { tags: ['Operação'], summary: 'Situação da leitura da rede e idade do dado de cada token', security: [{}], responses: { '200': { description: 'ok ou degraded', content: { 'application/json': { schema: { $ref: '#/components/schemas/Status' } } } }, '503': { description: 'Nenhum token com dado atual.', content: { 'application/json': { schema: { $ref: '#/components/schemas/Status' } } } } } } },
      '/webhooks': { post: { tags: ['Webhooks'], summary: 'Cria um webhook', description: 'Exige chave com escopo `webhooks`. O `secret` aparece só nesta resposta.', security: [{ ApiKey: [] }], requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['url', 'events'], properties: { url: { type: 'string', format: 'uri', description: 'https, endereço público.' }, events: { type: 'array', minItems: 1, items: { $ref: '#/components/schemas/EventType' } } } } } } }, responses: { '201': { description: 'Criado', content: { 'application/json': { schema: { $ref: '#/components/schemas/WebhookCreated' } } } }, '400': err('url ou events inválidos.'), '401': err('Sem chave ou chave inválida.'), '403': err('Chave sem o escopo, ou requisição sem TLS.'), '429': err('Limite excedido.'), '503': err('Webhooks não habilitados neste ambiente.') } } },
      '/webhooks/{id}': { delete: { tags: ['Webhooks'], summary: 'Remove um webhook da própria chave', security: [{ ApiKey: [] }], parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } }], responses: { '204': { description: 'Removido' }, '401': err('Sem chave ou chave inválida.'), '403': err('Chave sem o escopo.'), '404': err('Não existe para esta chave.') } } },
    },
    webhooks: {
      event: { post: { summary: 'Entrega de evento ao parceiro', description: 'Cabeçalhos: X-Kiryat-Event, X-Kiryat-Event-Id (use para idempotência), X-Kiryat-Timestamp, X-Kiryat-Signature = v1=HMAC-SHA256(secret, "<timestamp>.<corpo>"). Responda 2xx; qualquer outra resposta gera nova tentativa com espera crescente.', requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Event' } } } }, responses: { '2XX': { description: 'Recebido' } } } },
    },
    components: {
      securitySchemes: { ApiKey: { type: 'http', scheme: 'bearer', description: 'Chave de parceiro: `Authorization: Bearer kgd_…`. Opcional nas leituras (aumenta o limite); obrigatória nos webhooks.' } },
      schemas: {
        Status_: { type: 'string', enum: STATUS },
        EventType: { type: 'string', enum: ['token.status_changed', 'token.issuance_released', 'token.redeemed', 'token.reserve_changed'] },
        Error: { type: 'object', required: ['code', 'message', 'requestId'], properties: { code: { type: 'string' }, message: { type: 'string' }, requestId: { type: 'string' } } },
        ProofAccounts: { type: 'object', description: 'Contas on-chain de onde cada número foi lido. Todas derivadas do mint, nunca informadas por terceiros.', required: ['program', 'mint', 'pool', 'tokenVault', 'quoteVault', 'metadata', 'reserveMint'], properties: { program: { type: 'string' }, mint: { type: 'string' }, pool: { type: 'string' }, tokenVault: { type: 'string' }, quoteVault: { type: 'string' }, metadata: { type: 'string' }, reserveMint: str } },
        Token: {
          type: 'object',
          required: ['mint', 'symbol', 'name', 'logo', 'decimals', 'redemptionValueUsd', 'totalSupply', 'lockedInPool', 'availableForSale', 'circulating', 'reserveUsd', 'coveragePercent', 'status', 'statusReason', 'slot', 'updatedAt', 'proofAccounts'],
          properties: {
            mint: { type: 'string' }, symbol: str, name: str, logo: str, decimals: { type: ['integer', 'null'] },
            redemptionValueUsd: { type: ['string', 'null'], description: '"1.00" somente com status COVERED. Senão null.' },
            totalSupply: str, lockedInPool: str, availableForSale: { ...str, description: 'Travado e não congelado nem pausado.' }, circulating: str, reserveUsd: str,
            coveragePercent: { ...str, description: 'reserveUsd ÷ circulating, duas casas, arredondado para baixo.' },
            status: { $ref: '#/components/schemas/Status_' }, statusReason: str, slot: { type: ['integer', 'null'] }, updatedAt: { type: ['string', 'null'], format: 'date-time' }, proofAccounts: { $ref: '#/components/schemas/ProofAccounts' },
          },
        },
        Price: { type: 'object', required: ['mint', 'redemptionValueUsd', 'status', 'vaultPrice', 'source'], properties: { mint: { type: 'string' }, redemptionValueUsd: str, status: { $ref: '#/components/schemas/Status_' }, statusReason: str, coveragePercent: str, vaultPrice: { type: ['object', 'null'], properties: { basis: { const: 'contract_policy_onchain' }, phase: { type: 'integer', enum: [1, 2] }, method: { type: 'string' }, buyPricePerTokenUsd: { type: 'string' }, sellFeeBps: { type: 'integer' }, netSellPerTokenUsd: { type: 'string' }, paused: { type: 'boolean' }, note: { type: 'string' } } }, source: { const: 'kiryat-onchain' }, slot: { type: ['integer', 'null'] }, updatedAt: str, proofAccounts: { $ref: '#/components/schemas/ProofAccounts' } } },
        Supply: { type: 'object', required: ['mint', 'totalSupply', 'lockedInPool', 'availableForSale', 'circulating', 'status'], properties: { mint: { type: 'string' }, decimals: { type: ['integer', 'null'] }, totalSupply: str, lockedInPool: str, availableForSale: str, circulating: str, raw: { type: ['object', 'null'], description: 'Inteiros em unidades mínimas, como string.' }, method: { type: 'string' }, status: { $ref: '#/components/schemas/Status_' }, statusReason: str, slot: { type: ['integer', 'null'] }, updatedAt: str, proofAccounts: { type: 'object' } } },
        Reserves: { type: 'object', required: ['mint', 'reserveUsd', 'coveragePercent', 'scope', 'bankBalance', 'status'], properties: { mint: { type: 'string' }, reserveUsd: str, reserveAsset: { type: ['string', 'null'], enum: ['USDC', 'USDT', null] }, reserveMint: str, reserveAccount: { type: 'string' }, coveragePercent: str, method: { type: 'string' }, scope: { const: 'onchain_only' }, bankBalance: { type: 'null' }, bankBalanceNote: { type: 'string' }, status: { $ref: '#/components/schemas/Status_' }, statusReason: str, slot: { type: ['integer', 'null'] }, updatedAt: str } },
        Identity: { type: 'object', required: ['mint', 'name', 'symbol', 'source', 'kiryatIdent'], properties: { mint: { type: 'string' }, name: str, symbol: str, decimals: { type: ['integer', 'null'] }, logo: str, metadataUri: str, network: { type: 'string' }, tokenProgram: str, mintAuthority: str, freezeAuthority: str, metadataUpdateAuthority: str, vaultAuthority: str, platformProgram: { type: 'string' }, onchainChecks: { type: 'array', items: { type: 'object', required: ['name', 'ok'], properties: { name: { type: 'string' }, ok: { type: 'boolean' }, detail: { type: 'string' } } } }, source: { const: 'kiryat-onchain' }, kiryatIdent: { type: 'object', properties: { url: str, note: { type: 'string' } } }, slot: { type: ['integer', 'null'] }, updatedAt: str } },
        History: { type: 'object', required: ['mint', 'count', 'items', 'nextBefore'], properties: { mint: { type: 'string' }, count: { type: 'integer' }, nextBefore: str, note: { type: 'string' }, items: { type: 'array', items: { type: 'object', required: ['slot', 'updatedAt', 'status'], properties: { slot: { type: 'integer' }, updatedAt: { type: 'string', format: 'date-time' }, status: { $ref: '#/components/schemas/Status_' }, statusReason: str, totalSupply: str, lockedInPool: str, availableForSale: str, circulating: str, reserveUsd: str, coveragePercent: str } } } } },
        Status: { type: 'object', required: ['status', 'network', 'tokens'], properties: { status: { type: 'string', enum: ['ok', 'degraded', 'unavailable'] }, network: { type: 'string' }, program: { type: 'string' }, source: { type: 'string' }, maxAgeSeconds: { type: 'integer' }, chain: { type: 'object', properties: { reachable: { type: 'boolean' }, lastAttemptAt: str } }, webhooks: { type: 'object' }, tokens: { type: 'array', items: { type: 'object', properties: { mint: { type: 'string' }, status: { $ref: '#/components/schemas/Status_' }, slot: { type: ['integer', 'null'] }, updatedAt: str, ageSeconds: { type: ['integer', 'null'] } } } } } },
        WebhookCreated: { type: 'object', required: ['id', 'url', 'events', 'secret', 'createdAt'], properties: { id: { type: 'string', format: 'uuid' }, url: { type: 'string' }, events: { type: 'array', items: { $ref: '#/components/schemas/EventType' } }, secret: { type: 'string', description: 'Mostrado só aqui.' }, createdAt: { type: 'string', format: 'date-time' }, signature: { type: 'object' }, note: { type: 'string' } } },
        Event: { type: 'object', required: ['id', 'type', 'createdAt', 'data'], properties: { id: { type: 'string', description: 'tipo:mint:slot — idempotente.' }, type: { $ref: '#/components/schemas/EventType' }, createdAt: { type: 'string', format: 'date-time' }, data: { type: 'object', required: ['mint', 'current', 'previous'], properties: { mint: { type: 'string' }, current: { type: 'object' }, previous: { type: 'object' } } } } },
      },
    },
  };
}
