#!/usr/bin/env node
// Assina a mensagem de verificação de carteira com um arquivo de chave da Solana (JSON com 64 números).
// Roda no computador de quem guarda a chave, sem rede. A chave nunca é impressa nem enviada.
//
//   node scripts/sign-wallet-challenge.js <arquivo-da-chave.json> <arquivo-com-a-mensagem.txt>
//   node scripts/sign-wallet-challenge.js <arquivo-da-chave.json> --message "linha1\nlinha2…"
//
// Imprime só a assinatura (base58), para colar no painel do Kiryat Ident.
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { base58Encode } from '../src/core/crypto.js';

const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/** Devolve { address, signature } ou lança erro com mensagem legível. Nunca inclui a chave no erro. */
export function signChallenge(keypairJson, message) {
  let arr;
  try { arr = JSON.parse(keypairJson); } catch { throw new Error('Arquivo de chave inválido: esperado JSON com 64 números.'); }
  if (!Array.isArray(arr) || arr.length !== 64 || !arr.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) throw new Error('Arquivo de chave inválido: esperado JSON com 64 números (formato da CLI da Solana).');
  const bytes = Buffer.from(arr);
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_PREFIX, bytes.subarray(0, 32)]), format: 'der', type: 'pkcs8' });
  const pub = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' }).subarray(-32);
  if (!pub.equals(bytes.subarray(32))) throw new Error('Arquivo de chave inconsistente: a parte pública não corresponde à privada.');
  const address = base58Encode(pub);
  const msg = String(message).replace(/\r\n/g, '\n').trim();
  const m = /^address:(.+)$/m.exec(msg);
  if (!m) throw new Error('A mensagem não traz a linha "address:". Copie a mensagem inteira gerada pelo painel.');
  if (m[1].trim() !== address) throw new Error(`Este arquivo é da carteira ${address}, mas a mensagem pede a carteira ${m[1].trim()}.`);
  return { address, signature: base58Encode(crypto.sign(null, Buffer.from(msg), privateKey)) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [keyFile, a, b] = process.argv.slice(2);
  if (!keyFile || !a || (a === '--message' && !b)) { console.error('Uso: node scripts/sign-wallet-challenge.js <chave.json> <mensagem.txt>\n  ou: node scripts/sign-wallet-challenge.js <chave.json> --message "<mensagem com \\n>"'); process.exit(1); }
  try {
    const message = a === '--message' ? b.replace(/\\n/g, '\n') : fs.readFileSync(a, 'utf8');
    const { address, signature } = signChallenge(fs.readFileSync(keyFile, 'utf8'), message);
    console.error(`Carteira: ${address}\nAssinatura (cole no painel):`);
    console.log(signature);
  } catch (e) { console.error('ERRO: ' + e.message); process.exit(1); }
}
