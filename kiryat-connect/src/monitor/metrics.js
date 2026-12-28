// Contadores de consultas da API pública (Fase 7). Só números: nenhum IP, nenhuma chave, nenhum parâmetro.
// Vivem na memória do processo e zeram a cada reinício; o painel informa desde quando contam.
const MINT = /[1-9A-HJ-NP-Za-km-z]{32,44}/;

/** Caminho → rota genérica, para a tabela não crescer com endereços. Caminho desconhecido vira "outros". */
export function routeOf(path) {
  const p = String(path).split('?')[0].replace(/\/+$/, '') || '/';
  if (p === '/health') return p;
  if (!p.startsWith('/v1/')) return 'outros';
  const generic = p.replace(MINT, '{mint}');
  return /^\/v1\/[a-z0-9{}/._-]{1,80}$/.test(generic) ? generic : 'outros';
}

/** @param {{ clock?: () => Date, maxRoutes?: number }} o */
export function createMetrics(o = {}) {
  const now = () => (o.clock ? o.clock() : new Date());
  const since = now().toISOString(), maxRoutes = o.maxRoutes ?? 200;
  const routes = new Map(), partners = new Map();
  const total = { requests: 0, ok: 0, clientErrors: 0, rateLimited: 0, serverErrors: 0 };
  let lastRequestAt = null;
  return {
    /** Chamado uma vez por pedido atendido. `key` é o id do parceiro ou null. */
    hit({ path, status, key }) {
      total.requests++; lastRequestAt = now().toISOString();
      if (status === 429) total.rateLimited++;
      else if (status >= 500) total.serverErrors++;
      else if (status >= 400) total.clientErrors++;
      else total.ok++;
      let r = routeOf(path);
      if (!routes.has(r) && routes.size >= maxRoutes) r = 'outros';
      const c = routes.get(r) ?? { requests: 0, errors: 0 };
      c.requests++; if (status >= 400) c.errors++;
      routes.set(r, c);
      if (key && (partners.has(key) || partners.size < 500)) partners.set(key, (partners.get(key) ?? 0) + 1);
    },
    snapshot: () => ({
      since, lastRequestAt, ...total, anonymous: total.requests - [...partners.values()].reduce((a, b) => a + b, 0),
      byRoute: [...routes].map(([route, c]) => ({ route, ...c })).sort((a, b) => b.requests - a.requests),
      byPartner: [...partners].map(([id, requests]) => ({ id, requests })).sort((a, b) => b.requests - a.requests),
    }),
  };
}
