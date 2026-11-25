/*
 * Testes de lógica (Node) para a aba Cunhagem — mesmos cálculos/validações da UI.
 * Roda: node contrato/../frontend/tests/mint-logic.test.js  (ou: node tests/mint-logic.test.js)
 */
const ML = require("../assets/mint-logic.js");

let pass = 0, fail = 0;
function ok(cond, name) { if (cond) { pass++; } else { fail++; console.error("  ✗ " + name); } }
function eq(a, b, name) { ok(a === b, name + "  (esperado " + b + ", obtido " + a + ")"); }
function throwsCode(fn, code, name) {
  try { fn(); fail++; console.error("  ✗ " + name + " (não lançou)"); }
  catch (e) { ok(e && e.code === code, name + "  (código " + (e && e.code) + ")"); }
}

// ---- parseUsdc ----
eq(ML.parseUsdc("1.00").toString(), "1000000", "parseUsdc 1.00 = 1_000_000");
eq(ML.parseUsdc("100").toString(), "100000000", "parseUsdc 100 = 100_000_000");
eq(ML.parseUsdc("0.01").toString(), "10000", "parseUsdc 0.01 = 10_000");
eq(ML.parseUsdc("0,01").toString(), "10000", "parseUsdc 0,01 (vírgula) = 10_000");
eq(ML.parseUsdc("").toString(), "0", "parseUsdc vazio = 0");
eq(ML.parseUsdc("abc").toString(), "-1", "parseUsdc inválido = -1");
eq(ML.parseUsdc("75000").toString(), "75000000000", "parseUsdc 75000 = 75_000_000_000");

// ---- computeTokensReleased ----
(function () {
  const r = ML.computeTokensReleased(25000000n, 6, 1000000n, 100000000n); // 100 USDC a 1,00
  eq(r.tokensBase.toString(), "100000000", "100 USDC a 1,00 => 100 tokens (base 100_000_000)");
  eq((r.tokensBase / ML.pow10(6)).toString(), "100", "=> 100 tokens inteiros");
})();
(function () {
  const r = ML.computeTokensReleased(50000000n, 9, 10000n, 75000000000n); // 75.000 USDC a 0,01
  eq(r.tokensBase.toString(), (7500000n * ML.pow10(9)).toString(), "50M: 75.000 USDC a 0,01 => 7,5M tokens");
})();
(function () {
  const r = ML.computeTokensReleased(100000000n, 6, 1000000n, 100000000n);
  eq(r.totalBase.toString(), (100000000n * ML.pow10(6)).toString(), "100M: totalBase correto");
})();

// hard caps
ML.HARD_CAPS.forEach((c) => ok(!!ML.computeTokensReleased(c, 6, 1000000n, 1000000n), "aceita hard cap " + c));
throwsCode(() => ML.computeTokensReleased(30000000n, 6, 1000000n, 1000000n), "UnsupportedTotalSupply", "rejeita 30M");
throwsCode(() => ML.computeTokensReleased(0n, 6, 1000000n, 1000000n), "ZeroTotalSupply", "rejeita supply 0");
throwsCode(() => ML.computeTokensReleased(25000000n, 6, 0n, 1000000n), "ZeroInitialPrice", "rejeita preço 0");
throwsCode(() => ML.computeTokensReleased(25000000n, 6, 1000000n, 0n), "ZeroInitialDeposit", "rejeita aporte 0");
throwsCode(() => ML.computeTokensReleased(25000000n, 10, 1000000n, 1000000n), "InvalidDecimals", "rejeita decimais > 9");
throwsCode(() => ML.computeTokensReleased(25000000n, 6, 2000000n, 1n), "ZeroTokensReleased", "rejeita liberação 0");
throwsCode(() => ML.computeTokensReleased(25000000n, 6, 1n, 25000000000001n), "ReleasedExceedsSupply", "rejeita liberação > supply");
(function () {
  const r = ML.computeTokensReleased(25000000n, 0, 1n, 25000000n); // libera exatamente o supply
  eq(r.tokensBase.toString(), "25000000", "libera exatamente o supply (ok)");
})();

// ---- validateMetadata (bytes UTF-8) ----
eq(ML.validateMetadata("ok", "OK", "https://x/y.json").length, 0, "metadados válidos: 0 erros");
eq(ML.validateMetadata("a".repeat(33), "S", "u")[0].code, "InvalidName", "nome 33 bytes => InvalidName");
eq(ML.validateMetadata("n", "b".repeat(11), "u")[0].code, "InvalidSymbol", "símbolo 11 => InvalidSymbol");
eq(ML.validateMetadata("n", "S", "c".repeat(201))[0].code, "InvalidUri", "uri 201 => InvalidUri");
eq(ML.validateMetadata("é".repeat(16), "S", "u").length, 0, "16×'é' (32 bytes) ok");
eq(ML.validateMetadata("é".repeat(17), "S", "u")[0].code, "InvalidName", "17×'é' (34 bytes) => InvalidName");

// ---- validateCreate (integração da lógica) ----
(function () {
  const v = ML.validateCreate({ name: "CMT", symbol: "CMT", uri: "https://x/y.json", decimals: 6, totalSupply: 25000000n, priceMinor: 1000000n, depositMinor: 100000000n });
  ok(v.ok === true, "validateCreate caminho feliz");
  eq(v.tokens.tokensBase.toString(), "100000000", "validateCreate retorna tokens");
})();
(function () {
  const v = ML.validateCreate({ name: "a".repeat(40), symbol: "CMT", uri: "u", decimals: 6, totalSupply: 30000000n, priceMinor: 0n, depositMinor: 0n });
  ok(v.ok === false, "validateCreate acumula erros");
  ok(v.errors.some((e) => e.code === "InvalidName"), "inclui InvalidName");
  ok(v.errors.some((e) => e.code === "UnsupportedTotalSupply"), "inclui UnsupportedTotalSupply");
})();

console.log("\n" + pass + " passaram, " + fail + " falharam (" + (pass + fail) + " testes).");
process.exit(fail === 0 ? 0 : 1);
