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

  // ============================================================
  // Token customizavel (novo modo) — validacoes PURAS e aditivas.
  // Nao alteram nenhuma funcao acima; apenas somam exports.
  // ============================================================
  var TOKEN_STANDARDS = ["spl", "token-2022"];
  var TOKEN_CATEGORIES = ["crypto_currency", "utility_token"];
  var BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  var MAX_FEE_PCT = 9; // teto da PARCELA DO USUARIO (a Casa recebe 1% a parte)
  var MAX_FEE_WALLETS = 4;

  // "1,5" | "1.5" -> basis points inteiros (bps). Retorna -1 se invalido.
  function pctToBps(str) {
    var s = String(str == null ? "" : str).trim().replace(",", ".");
    if (s === "") return 0;
    if (!/^\d*\.?\d*$/.test(s) || s === ".") return -1;
    var parts = s.split(".");
    var ip = parts[0] || "0";
    var fp = ((parts[1] || "") + "00").slice(0, 2);
    var bps = Number(ip) * 100 + Number(fp || "0");
    return Number.isFinite(bps) ? bps : -1;
  }

  function isBase58(s) {
    return BASE58_RE.test(String(s == null ? "" : s).trim());
  }

  // Features que exigem Token-2022 (taxa/deflacao/reflexao).
  function requiresToken2022(cfg) {
    // Recursos que só existem no Token-2022: taxa/deflação/reflexão (TransferFee)
    // e anti-baleia/anti-bot (Transfer Hook). SPL clássico não suporta nenhum deles.
    return (
      (pctToBps(cfg.feePct) > 0) ||
      !!cfg.antiWhaleEnabled ||
      !!cfg.antiBotEnabled
    );
  }

  // Valida categoria: exatamente uma selecionada.
  function validateCategory(crypto, utility) {
    var e = [];
    var n = (crypto ? 1 : 0) + (utility ? 1 : 0);
    if (n === 0) e.push({ field: "category", code: "CategoryRequired" });
    if (n > 1) e.push({ field: "category", code: "CategoryExclusive" });
    return e;
  }

  // Valida o rateio das carteiras de taxa. wallets: [{wallet, pct}]
  // Quando ha taxa (>0), a soma dos percentuais das carteiras deve ser 100%.
  function validateFeeSplit(feePct, wallets) {
    var e = [];
    var feeBps = pctToBps(feePct);
    if (feeBps < 0) { e.push({ field: "feePct", code: "InvalidFee" }); return e; }
    if (feeBps > MAX_FEE_PCT * 100) e.push({ field: "feePct", code: "FeeTooHigh" });
    var list = Array.isArray(wallets) ? wallets : [];
    if (feeBps === 0) return e; // sem taxa, carteiras sao irrelevantes
    if (list.length === 0) { e.push({ field: "feeWallets", code: "FeeWalletRequired" }); return e; }
    if (list.length > MAX_FEE_WALLETS) e.push({ field: "feeWallets", code: "TooManyFeeWallets" });
    var sum = 0;
    for (var i = 0; i < list.length; i++) {
      if (!isBase58(list[i].wallet)) e.push({ field: "feeWallets", code: "InvalidFeeWallet" });
      var b = pctToBps(list[i].pct);
      if (b < 0) { e.push({ field: "feeWallets", code: "InvalidFeeSplit" }); continue; }
      sum += b;
    }
    if (sum !== 10000) e.push({ field: "feeWallets", code: "FeeSplitNot100" });
    return e;
  }

  // Valida a configuracao completa do token customizavel.
  // cfg: {name, symbol, imageUrl, category:{crypto,utility}, standard,
  //       feePct, feeWallets, deflationEnabled, deflationPct,
  //       reflectionEnabled, reflectionPct, reflectionMinHold,
  //       antiWhaleEnabled, maxWalletPct, maxTxPct,
  //       antiBotEnabled, antiBotWindow, blacklistEnabled, blacklist:[...] }
  function validateCustomConfig(cfg) {
    var errors = validateMetadata(cfg.name, cfg.symbol, cfg.imageUrl || "");
    if (!cfg.name || !String(cfg.name).trim()) errors.push({ field: "name", code: "NameRequired" });
    if (!cfg.symbol || !String(cfg.symbol).trim()) errors.push({ field: "symbol", code: "SymbolRequired" });

    errors = errors.concat(validateCategory(cfg.category && cfg.category.crypto, cfg.category && cfg.category.utility));

    if (TOKEN_STANDARDS.indexOf(cfg.standard) < 0) errors.push({ field: "standard", code: "InvalidStandard" });

    errors = errors.concat(validateFeeSplit(cfg.feePct, cfg.feeWallets));

    // Features que dependem de Token-2022
    if (requiresToken2022(cfg) && cfg.standard !== "token-2022") {
      errors.push({ field: "standard", code: "RequiresToken2022" });
    }

    if (cfg.antiWhaleEnabled) {
      var mw = pctToBps(cfg.maxWalletPct), mt = pctToBps(cfg.maxTxPct);
      if (mw <= 0 || mw > 10000) errors.push({ field: "maxWalletPct", code: "InvalidMaxWallet" });
      if (mt <= 0 || mt > 10000) errors.push({ field: "maxTxPct", code: "InvalidMaxTx" });
    }
    var exempt = Array.isArray(cfg.antiWhaleExempt) ? cfg.antiWhaleExempt : [];
    if (exempt.length > 3) errors.push({ field: "antiWhaleExempt", code: "TooManyExempt" });
    for (var k = 0; k < exempt.length; k++) if (!isBase58(exempt[k])) { errors.push({ field: "antiWhaleExempt", code: "InvalidExemptAddr" }); break; }
    if (cfg.antiBotEnabled) {
      var w = parseInt(cfg.antiBotWindow, 10);
      if (!(w >= 1 && w <= 1000)) errors.push({ field: "antiBotWindow", code: "InvalidAntiBotWindow" });
    }
    if (cfg.blacklistEnabled) {
      var bl = Array.isArray(cfg.blacklist) ? cfg.blacklist : [];
      if (bl.length === 0) errors.push({ field: "blacklist", code: "BlacklistEmpty" });
      for (var j = 0; j < bl.length; j++) if (!isBase58(bl[j])) { errors.push({ field: "blacklist", code: "InvalidBlacklistAddr" }); break; }
    }

    return { ok: errors.length === 0, errors: errors };
  }

  return {
    HARD_CAPS: HARD_CAPS,
    byteLen: byteLen,
    pow10: pow10,
    parseUsdc: parseUsdc,
    computeTokensReleased: computeTokensReleased,
    validateMetadata: validateMetadata,
    validateCreate: validateCreate,
    // --- novos (token customizavel) ---
    TOKEN_STANDARDS: TOKEN_STANDARDS,
    TOKEN_CATEGORIES: TOKEN_CATEGORIES,
    MAX_FEE_PCT: MAX_FEE_PCT,
    MAX_FEE_WALLETS: MAX_FEE_WALLETS,
    pctToBps: pctToBps,
    isBase58: isBase58,
    requiresToken2022: requiresToken2022,
    validateCategory: validateCategory,
    validateFeeSplit: validateFeeSplit,
    validateCustomConfig: validateCustomConfig,
  };
});
