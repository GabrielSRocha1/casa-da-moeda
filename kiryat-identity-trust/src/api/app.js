import { buildRoutes } from './routes.js';
import { createHttp } from './http.js';

/** Monta a API sobre o container de serviços. `handleRequest` é testável sem sockets; `nodeHandler` encaixa em http/Express. */
export function createApp(k, options = {}) {
  const routes = buildRoutes(k, options);
  return { routes, ...createHttp({ routes, k, options }) };
}
