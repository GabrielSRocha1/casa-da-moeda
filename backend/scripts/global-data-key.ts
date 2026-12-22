/* eslint-disable no-console */
// Chaves de parceiro da Kiryat Global Data API. A chave aparece UMA vez, na criação; no banco fica só o hash.
//
// Uso (a partir de backend/, com DATABASE_URL no ambiente ou no .env):
//   npx tsx scripts/global-data-key.ts create "<parceiro>" [--scopes read,webhooks] [--limit 600]
//   npx tsx scripts/global-data-key.ts list
//   npx tsx scripts/global-data-key.ts revoke <id>
//
// Entregue a chave ao parceiro por canal seguro. Não a cole em chat, e-mail aberto, código ou documentação.

import 'dotenv/config';
import { createDatabase } from '../src/db/client.js';
import { PartnerKeys, SCOPES, type Scope } from '../src/modules/globaldata/partners.js';

function fail(msg: string): never { console.error(`\n✖ ${msg}\n`); process.exit(1); }
const [cmd, ...rest] = process.argv.slice(2);
const flag = (name: string): string | undefined => { const i = rest.indexOf(`--${name}`); return i >= 0 ? rest[i + 1] : undefined; };
if (!process.env.DATABASE_URL) fail('DATABASE_URL não definido.');

const database = await createDatabase(process.env.DATABASE_URL!, { ssl: ['1', 'true'].includes((process.env.DATABASE_SSL ?? '').toLowerCase()) });
const keys = new PartnerKeys(database.db);
try {
  if (cmd === 'create') {
    const partner = rest[0];
    if (!partner || partner.startsWith('--')) fail('Informe o nome do parceiro.');
    const scopes = (flag('scopes') ?? 'read').split(',').map((s) => s.trim());
    if (!scopes.every((s): s is Scope => (SCOPES as readonly string[]).includes(s))) fail(`Escopos válidos: ${SCOPES.join(', ')}.`);
    const limit = Number(flag('limit') ?? 600);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100_000) fail('--limit deve ser um inteiro entre 1 e 100000.');
    const { id, key } = await keys.create({ partner: partner!, scopes: scopes as Scope[], limitPerMinute: limit });
    console.log(`\n✔ Chave criada para "${partner}" (id ${id}, escopos: ${scopes.join(' ')}, ${limit}/min).\n\n  ${key}\n\n  Esta é a única vez em que a chave aparece. Guarde-a agora.\n`);
  } else if (cmd === 'list') {
    const rows = await keys.list();
    if (!rows.length) console.log('Nenhuma chave.');
    for (const r of rows) console.log(`${r.id}  ${r.keyPrefix}…  ${r.revokedAt ? 'REVOGADA' : 'ativa   '}  ${String(r.limitPerMinute).padStart(6)}/min  [${r.scopes}]  ${r.partner}  (último uso: ${r.lastUsedAt?.toISOString() ?? 'nunca'})`);
  } else if (cmd === 'revoke') {
    if (!/^[0-9a-f-]{36}$/i.test(rest[0] ?? '')) fail('Informe o id da chave (veja em "list").');
    console.log((await keys.revoke(rest[0]!)) ? '✔ Chave revogada. Ela deixa de funcionar imediatamente.' : 'Nenhuma chave ativa com este id.');
  } else fail('Comandos: create "<parceiro>" [--scopes read,webhooks] [--limit N] | list | revoke <id>');
} finally { await database.close(); }
