import { fileURLToPath } from 'node:url';
// Os testes do SDK sobem a API do backend e usam o vitest instalado lá (este pacote não tem node_modules próprio).
// Rodar a partir de backend/:  npx vitest run --root ../sdk/kiryat-global-data
export default {
  resolve: { alias: { vitest: fileURLToPath(new URL('../../backend/node_modules/vitest/dist/index.js', import.meta.url)) } },
  test: { environment: 'node', include: ['test/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 60_000, pool: 'forks' },
};
