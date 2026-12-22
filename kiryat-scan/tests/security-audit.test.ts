import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Varredura estática transversal: regras que valem para TODO o código-fonte do repositório. */
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const files = walk('src').filter((f) => /\.(ts|js|html|css)$/.test(f));
const read = (f: string): string => readFileSync(f, 'utf8');

describe('Auditoria estática transversal', () => {
  it('há arquivos para auditar', () => assert.ok(files.length > 40));
  it('nenhum sink perigoso de DOM/execução dinâmica (innerHTML, outerHTML, insertAdjacentHTML, document.write, eval, new Function, setTimeout(string))', () => {
    const bad = /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function\s*\(|setTimeout\s*\(\s*['"`]|setInterval\s*\(\s*['"`]/;
    for (const f of files) assert.doesNotMatch(read(f), bad, f);
  });
  it('nenhum child_process, vm, worker, require dinâmico ou import dinâmico em src', () => {
    for (const f of files.filter((x) => x.endsWith('.ts'))) assert.doesNotMatch(read(f).replace(/:\s*import\(['"][^'"]+['"]\)\.\w+/g, ': TIPO'), /child_process|node:vm|worker_threads|\brequire\s*\(|\bimport\s*\(/, f); // import('x').T em posição de tipo é apagado na compilação
  });
  it('nenhum console.log/debug em src (vazamento acidental em log); apenas stderr controlado', () => {
    for (const f of files.filter((x) => x.endsWith('.ts'))) assert.doesNotMatch(read(f), /console\.(log|debug|info|dir)\s*\(/, f);
  });
  it('nenhum segredo embutido: chaves PEM, base58 de 64+ bytes, hex de 64, prefixos de chave de API, strings "Bearer <token>" literais', () => {
    // 0xddf252ad…: tópico público keccak do evento ERC-20 Transfer (constante de protocolo, não segredo)
    const PUBLIC_TOPIC = 'ddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
    const pats = [/-----BEGIN [A-Z ]*KEY-----/, /\b[1-9A-HJ-NP-Za-km-z]{80,90}\b/, /\b[0-9a-fA-F]{64}\b/, /\b(sk|pk|api|key)[_-][A-Za-z0-9]{24,}\b/, /Bearer [A-Za-z0-9._-]{20,}/];
    for (const f of files) for (const p of pats) { if (f === join('src', 'networks', 'catalog.ts') && /\{64\}/.test(String(p)) && !/BEGIN/.test(String(p))) continue; /* hashes de gênese: identidade pública de rede */ assert.doesNotMatch(read(f).replace(PUBLIC_TOPIC, ''), p, `${f} ${p}`); }
  });
  it('nenhum Set-Cookie/document.cookie; CORS aberto SÓ no Scan público (somente leitura, sem credenciais); consoles autenticados sem CORS', () => {
    for (const f of files.filter((x) => x.endsWith('.ts'))) { assert.doesNotMatch(read(f), /set-cookie|document\.cookie/i, f); if (f !== join('src', 'scan', 'server.ts')) assert.doesNotMatch(read(f), /access-control-allow/i, f); }
  });
  it('UI: nenhum script/estilo/fonte/imagem externos (CSP self-contained) e nenhum localStorage/sessionStorage guardando token', () => {
    for (const f of files.filter((x) => /ui|\.html|\.css|\.js/.test(x))) { const c = read(f); assert.doesNotMatch(c, /<script[^>]+src=["']?(https?:)?\/\/|<link[^>]+href=["']?(https?:)?\/\/|@import|url\(\s*["']?https?:/i, f); if (!f.includes(join('scan', 'ui'))) assert.doesNotMatch(c, /localStorage|sessionStorage|indexedDB/, f); /* Scan público: só preferências do visitante, sem login/token */ }
  });
  it('Scan é somente leitura: nenhuma rota POST/PUT/PATCH/DELETE no servidor público', () => {
    const c = read('src/scan/server.ts'); assert.doesNotMatch(c, /method === ['"](POST|PUT|PATCH|DELETE)['"]/);
  });
  // (o teste dos servidores autenticados — console/pool/mint/admin — ficou no pacote de origem: esses módulos não fazem parte do Scan)
  it('aleatoriedade de segurança vem de node:crypto (nenhum Math.random em src/**.ts fora de UI)', () => {
    for (const f of files.filter((x) => x.endsWith('.ts') && !/ui/.test(x))) assert.doesNotMatch(read(f), /Math\.random\s*\(/, f);
  });
  it('JSON.parse de entrada externa fica protegido (nenhum JSON.parse sem try/catch ou validação ModuleError em servidores)', () => {
    for (const f of files.filter((x) => /server\.ts$|console\.ts$/.test(x))) { const c = read(f); if (/JSON\.parse/.test(c)) assert.match(c, /try\s*\{[\s\S]*JSON\.parse|catch/, f); }
  });
});
