#!/usr/bin/env node
// Verificacao publica do titular fixado no contrato (PROMPT_MESTRE v6, secao 3.1).
//
// Recalcula SHA-256("KIRYAT_HOLDER_V1" || "47509953000143") e compara com a
// constante AUTHORIZED_HOLDER_HASH compilada em
//   programs/liquidity_pool/src/holder.rs
// Qualquer pessoa roda este script para conferir que o valor on-chain
// corresponde ao CNPJ declarado. Nao precisa de rede nem de chaves.
//
// Uso:  node scripts/verify-holder-hash.mjs

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const DOMAIN = "KIRYAT_HOLDER_V1";
const CNPJ = "47509953000143"; // Util Atividade Web — 47.509.953/0001-43

function sha256(domain, cnpjDigits) {
  return createHash("sha256")
    .update(Buffer.concat([Buffer.from(domain), Buffer.from(cnpjDigits)]))
    .digest();
}

// --- digitos verificadores do CNPJ (prova aritmetica, secao 2) ---
function cnpjCheckDigits(base12) {
  const dv = (nums, pesos) => {
    let s = 0;
    for (let i = 0; i < pesos.length; i++) s += parseInt(nums[i], 10) * pesos[i];
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  const d1 = dv(base12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = dv(base12 + d1, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return `${d1}${d2}`;
}

// --- le a constante do codigo-fonte Rust ---
function readCompiledHash() {
  const here = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(
    join(here, "..", "programs", "liquidity_pool", "src", "holder.rs"),
    "utf8",
  );
  const m = src.match(/AUTHORIZED_HOLDER_HASH:\s*\[u8;\s*32\]\s*=\s*\[([\s\S]*?)\]/);
  if (!m) throw new Error("nao achei AUTHORIZED_HOLDER_HASH em holder.rs");
  const bytes = m[1]
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => parseInt(s, 10));
  if (bytes.length !== 32) throw new Error(`esperava 32 bytes, achei ${bytes.length}`);
  return Buffer.from(bytes);
}

const expected = sha256(DOMAIN, CNPJ);
const dv = cnpjCheckDigits(CNPJ.slice(0, 12));
const compiled = readCompiledHash();

console.log("Dominio................:", DOMAIN);
console.log("CNPJ (normalizado).....:", CNPJ);
console.log("Digitos verificadores..:", `calculados=${dv}  declarados=${CNPJ.slice(12)}`);
console.log("SHA-256 recalculado....:", expected.toString("hex"));
console.log("Constante compilada....:", compiled.toString("hex"));

const dvOk = dv === CNPJ.slice(12);
const hashOk = expected.equals(compiled);

console.log("");
console.log("Digitos verificadores:", dvOk ? "OK" : "FALHA");
console.log("Hash do titular......:", hashOk ? "OK (constante confere com o CNPJ)" : "FALHA");

if (!dvOk || !hashOk) {
  process.exit(1);
}
console.log("\nTudo certo: o contrato so aceita lastro do CNPJ 47.509.953/0001-43.");
