#!/usr/bin/env node
// Gera a chave Ed25519 de assinatura de manifestos. A chave PRIVADA é gravada com chmod 600 e NUNCA é impressa.
import fs from 'node:fs';
import { generateEd25519KeyPair, keyIdOf } from '../src/core/crypto.js';
const out = process.argv[2];
if (!out) { console.error('uso: node scripts/gen-signing-key.js <caminho-da-chave-privada.pem>'); process.exit(1); }
if (fs.existsSync(out)) { console.error(`${out} já existe; não será sobrescrito.`); process.exit(1); }
const kp = generateEd25519KeyPair();
fs.writeFileSync(out, kp.privateKeyPem, { mode: 0o600 });
fs.writeFileSync(out + '.pub', kp.publicKeyPem);
console.log(`Chave privada: ${out} (0600)\nChave pública: ${out}.pub\nkeyId: ${keyIdOf(kp.publicKeyPem)}\nGuarde a privada em KMS/HSM ou cofre; faça backup offline.`);
