// Geração do OpenAPI 3.1 a partir da MESMA tabela de rotas usada em runtime (sem divergência entre doc e código).
const schemas = {
  Error: { type: 'object', required: ['error'], properties: { error: { type: 'object', required: ['code', 'message'], properties: { code: { type: 'string' }, message: { type: 'string' }, details: { type: 'object' }, requestId: { type: 'string' } } } } },
  PageMeta: { type: 'object', properties: { page: { type: 'integer' }, limit: { type: 'integer' }, total: { type: 'integer' }, totalPages: { type: 'integer' } } },
  TokenSummary: { type: 'object', properties: { tokenId: { type: 'string', example: 'ktk_0123456789abcdef0123' }, key: { type: 'string', description: 'rede:endereço — identificador fundamental' }, name: { type: 'string' }, symbol: { type: 'string' }, network: { type: 'string' }, address: { type: 'string' }, decimals: { type: 'integer' }, status: { type: 'string', enum: ['pending_verification', 'verified', 'suspended', 'revoked'] }, issuerId: { type: 'string' }, website: { type: ['string', 'null'] }, logo: { type: ['string', 'null'] } } },
  PriceQuote: { type: ['object', 'null'], properties: { kind: { type: 'string' }, value: { type: 'string' }, currency: { type: 'string' }, asOf: { type: 'string', format: 'date-time' }, methodology: { type: 'string' }, confidence: { type: 'string', enum: ['none', 'low', 'medium', 'high'] }, sources: { type: 'array', items: {} } } },
  PriceIntelligence: { type: 'object', description: 'Seis categorias SEMPRE separadas. Valor nominal, valor de resgate e preço do cofre não são preço de mercado.', properties: { nominalValue: { type: ['object', 'null'], description: 'Declarado pelo emissor' }, redemptionValue: { type: ['object', 'null'], description: 'Valor de resgate contratual' }, marketPrice: { $ref: '#/components/schemas/PriceQuote' }, referencePrice: { $ref: '#/components/schemas/PriceQuote' }, estimatedPrice: { type: ['object', 'null'], description: 'Estimativa sem mercado ativo (isEstimate=true)' }, vaultPrice: { type: ['object', 'null'], description: 'Preço que o contrato do cofre pratica, lido na rede (kind=vault_policy). Não é preço de mercado.' }, displayPrice: { type: ['object', 'null'], description: 'Qual grandeza usar para avaliar um saldo: marketPrice quando existe; senão vaultPrice. Traz o kind de origem.' }, confidence: { type: 'string' }, warnings: { type: 'array', items: { type: 'object' } }, disclaimer: { type: 'string' } } },
  Manifest: { type: 'object', description: 'Manifesto assinado (Ed25519) sobre JSON canônico', properties: { schema: { const: 'kiryat.manifest/1' }, manifestId: { type: 'string' }, type: { enum: ['token', 'issuer', 'reserves'] }, subject: { type: 'string' }, version: { type: 'integer' }, previousHash: { type: ['string', 'null'] }, publishedAt: { type: 'string', format: 'date-time' }, hash: { type: 'string' }, signature: { type: 'object', properties: { alg: { const: 'Ed25519' }, keyId: { type: 'string' }, value: { type: 'string', description: 'base64' } } } } },
  ReserveReport: { type: 'object', description: 'Ativos por classe de evidência, passivos, cobertura em basis points e nível de prova', properties: { proofLevel: { enum: ['insufficient', 'wallet_balances_only', 'partial', 'verified_scope'] }, coverage: { type: 'object' }, assets: { type: 'object' }, liabilities: { type: 'object' }, warnings: { type: 'array', items: { type: 'object' } }, audit: { type: 'object' } } },
  CandidateCheck: { type: 'object', required: ['network', 'address'], properties: { network: { type: 'string' }, address: { type: 'string' }, name: { type: 'string' }, symbol: { type: 'string' }, logoSha256: { type: 'string' } } },
};

export function buildOpenApi(routes, base = '/api/v1') {
  const paths = {};
  for (const r of routes) {
    if (r.hidden) continue; // páginas HTML e arquivos estáticos não fazem parte da API
    const pathKey = r.path.replace(/:([A-Za-z]+)/g, '{$1}');
    const op = {
      summary: r.summary, tags: r.tags ?? [], operationId: `${r.method.toLowerCase()}_${pathKey.replace(/[^A-Za-z0-9]+/g, '_')}`,
      parameters: [
        ...[...r.path.matchAll(/:([A-Za-z]+)/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'string' } })),
        ...(r.query ?? []).map((q) => ({ name: q, in: 'query', schema: { type: q === 'page' || q === 'limit' ? 'integer' : 'string' } })),
      ],
      responses: { 200: { description: 'OK', content: { 'application/json': { schema: responseSchema(r) } } }, 400: { $ref: '#/components/responses/Error' }, 404: { $ref: '#/components/responses/Error' }, 429: { description: 'Rate limit', headers: { 'Retry-After': { schema: { type: 'integer' } } }, content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
    };
    if (r.public) { op.security = [{}, { PartnerKey: [] }]; op['x-cache-seconds'] = r.cacheSec ?? 0; }
    else if (r.service) { op.security = [{ ServiceBearer: [] }]; if (r.scope) op['x-required-scope'] = r.scope; }
    else if (r.oauth) { op.security = []; op.requestBody = { required: true, content: { 'application/x-www-form-urlencoded': { schema: { type: 'object', required: ['grant_type', 'client_assertion_type', 'client_assertion'], properties: { grant_type: { const: 'client_credentials' }, client_assertion_type: { const: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer' }, client_assertion: { type: 'string', description: 'JWT EdDSA assinado pelo cliente (iss=sub=client_id, aud=endpoint de token, exp ≤ 120 s, jti único)' }, scope: { type: 'string' } } } } } }; }
    else if (!r.noAuth) { op.security = [{ SessionBearer: [] }]; op['x-required-permission'] = r.perm; if (r.stepUp) { op['x-step-up-otp'] = true; op.parameters.push({ name: 'x-kiryat-otp', in: 'header', required: true, description: 'Código TOTP NOVO para ação crítica', schema: { type: 'string', pattern: '^\\d{6}$' } }); } op.responses[401] = { $ref: '#/components/responses/Error' }; op.responses[403] = { $ref: '#/components/responses/Error' }; }
    if (r.body && !r.oauth) op.requestBody = { required: true, content: { 'application/json': { schema: r.path.endsWith('/tokens/check') ? { $ref: '#/components/schemas/CandidateCheck' } : { type: 'object' } } } };
    (paths[pathKey] ??= {})[r.method.toLowerCase()] = op;
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Kiryat Token Identity & Trust API', version: '1.0.0', description: 'Registro oficial e verificável dos tokens Kiryat: identidade, emissor, preço, liquidez e evidências de reservas. API pública somente leitura; nunca movimenta ativos. Verificação aqui é técnica — não é certificação jurídica, recomendação de investimento ou garantia de listagem em plataformas de terceiros.' },
    servers: [{ url: '/' }],
    tags: [...new Set(routes.flatMap((r) => r.tags ?? []))].map((name) => ({ name })),
    paths,
    components: {
      schemas,
      responses: { Error: { description: 'Erro', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
      securitySchemes: {
        PartnerKey: { type: 'apiKey', in: 'header', name: 'x-partner-key', description: 'Opcional: eleva o limite de requisições. Não concede acesso administrativo.' },
        ServiceBearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT', description: 'Access token de POST /oauth/token (OAuth 2.0 client credentials). Só para rotas /service; não substitui a sessão de operador.' },
        SessionBearer: { type: 'http', scheme: 'bearer', description: 'Token de sessão de POST /admin/session (chave de API + TOTP). Ações críticas exigem também x-kiryat-otp novo.' },
      },
    },
  };
}

function responseSchema(r) {
  if (r.path.endsWith('/tokens') && r.public) return { type: 'object', properties: { data: { type: 'array', items: { $ref: '#/components/schemas/TokenSummary' } }, meta: { $ref: '#/components/schemas/PageMeta' } } };
  if (r.path.endsWith('/price')) return { $ref: '#/components/schemas/PriceIntelligence' };
  if (r.path.endsWith('/reserves') && r.public) return { type: 'object', properties: { status: { enum: ['no_published_report', 'current', 'stale'] }, report: { oneOf: [{ $ref: '#/components/schemas/ReserveReport' }, { type: 'null' }] } } };
  if (r.path.endsWith('/manifest')) return { type: 'object', properties: { manifest: { $ref: '#/components/schemas/Manifest' }, verification: { type: 'object' } } };
  return { type: 'object' };
}
