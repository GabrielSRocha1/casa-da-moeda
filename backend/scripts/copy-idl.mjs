// Copia os IDLs (src/**/idl/*.json) para o dist espelhado.
// O `tsc` NAO copia .json que sao lidos via readFileSync em runtime
// (factory-client.ts / bank-reserve-client.ts). Sem isto, o build de producao
// (dist/) e o deploy serverless (Vercel) ficam sem o IDL e as rotas on-chain quebram.
import { cpSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const root = dirname(scriptsDir); // backend/
const srcRoot = join(root, 'src');
const distRoot = join(root, 'dist');

/** Coleta todos os *.json dentro de qualquer pasta `idl/` sob src/. */
function collect(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) collect(p, acc);
    else if (p.endsWith('.json') && dirname(p).endsWith('idl')) acc.push(p);
  }
  return acc;
}

let n = 0;
for (const file of collect(srcRoot)) {
  const dest = join(distRoot, relative(srcRoot, file));
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(file, dest);
  n++;
}
console.log(`[copy-idl] ${n} IDL(s) copiados para dist/`);
