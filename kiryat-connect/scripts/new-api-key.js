// Gera uma chave de parceiro. Uso: node scripts/new-api-key.js <id> [limite por minuto]
// A chave aparece UMA vez, aqui, para ser entregue ao parceiro. No servidor fica só o SHA-256 (a linha JSON abaixo),
// que vai dentro da lista do arquivo apontado por KIRYAT_CONNECT_API_KEYS_FILE.
import { createHash, randomBytes } from 'node:crypto';

const [id, limit] = process.argv.slice(2);
if (!id || !/^[a-zA-Z0-9_.-]{1,64}$/.test(id) || (limit !== undefined && !/^[1-9]\d{0,4}$/.test(limit))) {
  console.error('Uso: node scripts/new-api-key.js <id> [limite por minuto]');
  process.exit(1);
}
const key = 'kgc_' + randomBytes(32).toString('base64url');
console.log('Chave (entregar ao parceiro; não é guardada em lugar nenhum):');
console.log(key);
console.log('\nEntrada para o arquivo de chaves:');
console.log(JSON.stringify({ id, sha256: createHash('sha256').update(key).digest('hex'), ...(limit ? { limit: Number(limit) } : {}) }));
