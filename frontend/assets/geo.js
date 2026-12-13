/* =========================================================
   CMMD Geo — país do visitante por IP (borda da Vercel)
   ---------------------------------------------------------
   Consulta GET /api/geo (header x-vercel-ip-country) UMA vez
   por sessão (cache em sessionStorage) e expõe helpers para:
   - idioma sugerido (pt/es/en)  → usado pelo i18n quando o
     usuário ainda não escolheu um idioma manualmente;
   - DDI sugerido               → pré-seleciona selects de
     telefone, sem impedir o usuário de trocar.
   Sem o header (dev/local), cai para navigator.language.
   Nunca usar para segurança — é só conveniência de UI.
   ========================================================= */
(function () {
  'use strict';

  var SS_KEY = 'cmmd_geo_country';

  function apiUrl(path) {
    var base = (window.CMMD_ENV && typeof window.CMMD_ENV.API_URL === 'string')
      ? window.CMMD_ENV.API_URL
      : (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'http://localhost:3333' : '');
    return base.replace(/\/+$/, '') + path;
  }

  /** País (ISO-3166 alpha-2) do locale do navegador, ex.: 'pt-BR' → 'BR'. */
  function countryFromNavigator() {
    var loc = String((navigator.languages && navigator.languages[0]) || navigator.language || '');
    var m = loc.match(/-([A-Za-z]{2})\b/);
    return m ? m[1].toUpperCase() : null;
  }

  var pending = null;
  /** Promise<string|null> com o país detectado (cacheado por sessão). */
  function country() {
    try {
      var cached = sessionStorage.getItem(SS_KEY);
      if (cached) return Promise.resolve(cached === '??' ? countryFromNavigator() : cached);
    } catch (e) {}
    if (pending) return pending;
    pending = fetch(apiUrl('/api/geo'))
      .then(function (r) { return r.json(); })
      .then(function (j) { return (j && j.data && j.data.country) || null; })
      .catch(function () { return null; })
      .then(function (c) {
        // '??' marca "consultado, sem país" — evita refazer a chamada a cada página.
        try { sessionStorage.setItem(SS_KEY, c || '??'); } catch (e) {}
        return c || countryFromNavigator();
      });
    return pending;
  }

  /* País → idioma do site (pt/es/en). */
  var LANG_PT = { BR: 1, PT: 1, AO: 1, MZ: 1, CV: 1, GW: 1, ST: 1, TL: 1 };
  var LANG_ES = { ES: 1, AR: 1, PY: 1, UY: 1, CL: 1, CO: 1, MX: 1, PE: 1, VE: 1, BO: 1, EC: 1, GT: 1, CR: 1, PA: 1, DO: 1, HN: 1, NI: 1, SV: 1, CU: 1, PR: 1, GQ: 1 };
  function langFor(c) {
    if (!c) return null;
    if (LANG_PT[c]) return 'pt';
    if (LANG_ES[c]) return 'es';
    return 'en';
  }

  /* País → DDI (código de discagem). Só os países oferecidos nos selects do site. */
  var DDI = { BR: '55', PY: '595', AR: '54', UY: '598', US: '1', CA: '1', PT: '351' };
  function ddiFor(c) { return (c && DDI[c]) || null; }

  /**
   * Pré-seleciona um <select> de DDI pelo país do IP, SEM atropelar o usuário:
   * só aplica se ele ainda não mexeu no campo (uma troca manual cancela o ajuste).
   */
  function presetDdiSelect(sel) {
    if (!sel) return;
    var touched = false;
    sel.addEventListener('change', function () { touched = true; }, { once: true });
    country().then(function (c) {
      var ddi = ddiFor(c);
      if (!ddi || touched || document.activeElement === sel) return;
      for (var i = 0; i < sel.options.length; i++) {
        if (sel.options[i].value === ddi) { sel.value = ddi; sel.dispatchEvent(new Event('ddi-preset')); return; }
      }
    });
  }

  window.CMMDGeo = { country: country, langFor: langFor, ddiFor: ddiFor, presetDdiSelect: presetDdiSelect };
})();
