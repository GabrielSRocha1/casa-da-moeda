// Build para ambientes que não executam TypeScript direto (função serverless da Vercel):
// compila src/ + scripts/app.ts para dist/ (JS puro, sem dependências) e copia os arquivos estáticos da interface.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
rmSync(resolve(root, 'dist'), { recursive: true, force: true });
const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
execFileSync(process.execPath, [tsc, '-p', resolve(root, 'tsconfig.build.json')], { stdio: 'inherit', cwd: root });
cpSync(resolve(root, 'src/scan/ui'), resolve(root, 'dist/src/scan/ui'), { recursive: true });
// outputDirectory da Vercel: não há arquivo estático (a própria função serve a interface), mas o diretório precisa existir.
mkdirSync(resolve(root, 'public'), { recursive: true });
writeFileSync(resolve(root, 'public/.gitkeep'), '');
console.log('Kiryat Scan compilado em dist/');
