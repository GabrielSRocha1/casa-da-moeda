/*
 * mint-logic.js — logica PURA do create_backed_token (espelho do contrato).
 * UMD: funciona no browser (window.MINT_LOGIC) e no Node (require), para que os
 * testes rodem exatamente a mesma logica da UI. Sem efeitos colaterais.
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) module.exports = factory();
  else root.MINT_LOGIC = factory();
})(typeof self !== "undefined" ? self : this, function () {
  var HARD_CAPS = [25000000n, 50000000n, 100000000n];

  function byteLen(s) {
    return new TextEncoder().encode(s == null ? "" : String(s)).length;
  }
  function pow10(n) {
    var r = 1n;
    for (var i = 0; i < n; i++) r *= 10n;
    return r;
  }
  // Converte string em USDC (6 casas) para unidades minimas (BigInt).
  // Retorna -1n se o formato for invalido.
  function parseUsdc(str) {
    var s = String(str == null ? "" : str).trim().replace(",", ".");
    if (s === "") return 0n;
    if (!/^\d*\.?\d*$/.test(s) || s === ".") return -1n;
    var parts = s.split(".");
    var ip = parts[0] || "0";
    var fp = (parts[1] || "") + "000000";
    fp = fp.slice(0, 6);
    return BigInt(ip) * 1000000n + BigInt(fp || "0");
  }

  // Calcula tokens liberados (em unidades minimas) ou lanca {code}.
  // tokens = deposito * 10^decimals / preco
  function computeTokensReleased(totalSupply, decimals, priceMinor, depositMinor) {
    var ts = BigInt(totalSupply);
    var dec = Number(decimals);
    var price = BigInt(priceMinor);
    var dep = BigInt(depositMinor);
    if (ts === 0n) throw { code: "ZeroTotalSupply" };
    if (!HARD_CAPS.some(function (c) { return c === ts; })) throw { code: "UnsupportedTotalSupply" };
    if (!(dec >= 0 && dec <= 9)) throw { code: "InvalidDecimals" };
    if (price <= 0n) throw { code: "ZeroInitialPrice" };
    if (dep <= 0n) throw { code: "ZeroInitialDeposit" };
    var scale = pow10(dec);
    var totalBase = ts * scale;
    var tokensBase = (dep * scale) / price;
    if (tokensBase === 0n) throw { code: "ZeroTokensReleased" };
    if (tokensBase > totalBase) throw { code: "ReleasedExceedsSupply" };
    return { tokensBase: tokensBase, totalBase: totalBase, scale: scale };
  }

  function validateMetadata(name, symbol, uri) {
    var e = [];
    if (byteLen(name) > 32) e.push({ field: "name", code: "InvalidName" });
    if (byteLen(symbol) > 10) e.push({ field: "symbol", code: "InvalidSymbol" });
    if (byteLen(uri) > 200) e.push({ field: "uri", code: "InvalidUri" });
    return e;
  }

  // inp: {name, symbol, uri, decimals, totalSupply, priceMinor, depositMinor}
  function validateCreate(inp) {
    var errors = validateMetadata(inp.name, inp.symbol, inp.uri);
    var tokens = null;
    try {
      tokens = computeTokensReleased(inp.totalSupply, inp.decimals, inp.priceMinor, inp.depositMinor);
    } catch (err) {
      errors.push({ field: "calc", code: err.code });
    }
    return { ok: errors.length === 0, errors: errors, tokens: tokens };
  }

  return {
    HARD_CAPS: HARD_CAPS,
    byteLen: byteLen,
    pow10: pow10,
    parseUsdc: parseUsdc,
    computeTokensReleased: computeTokensReleased,
    validateMetadata: validateMetadata,
    validateCreate: validateCreate,
  };
});
