/* Kiryat Scan — identidade dos tokens (sincronizada do Kiryat Ident e conferida na rede pelo próprio Scan).
   Duas origens que nunca se misturam na tela: "Na rede" (lido da Solana pelo Scan) e "Kiryat Ident" (registro de identidade).
   Todo texto externo entra via textContent (nunca HTML montado a partir de texto); imagem só a que o próprio Scan serve, depois de validada. */
(function () {
  'use strict';
  var STATUS = {
    VERIFIED_BY_KIRYAT: ['Verificado pela Kiryat', 'ok', 'A identidade foi verificada pelo Kiryat Ident e o mint foi conferido na rede pelo Kiryat Scan.'],
    IDENTIFIED: ['Identificado', 'warn', 'Há identidade registrada no Kiryat Ident e o mint foi conferido na rede. A identidade ainda NÃO foi verificada.'],
    INDEXED: ['Indexado', 'info', 'O Kiryat Scan lê este ativo na rede. Não há identidade registrada para ele.'],
    UNVERIFIED: ['Não verificado', 'na', 'Existe um registro de identidade, mas ele não pôde ser confirmado na rede (ou saiu do registro).'],
    SUSPENDED: ['Suspenso', 'bad', 'Identidade suspensa ou revogada pelo Kiryat Ident.']
  };
  var DISCLAIMER = '"Verificado pela Kiryat" é uma verificação feita pela própria Kiryat (Kiryat Ident). Não é certificação, auditoria, endosso ou garantia de terceiros, de órgão regulador ou de corretora, e não diz nada sobre valor, segurança ou lastro do ativo.';
  var ORIGIN = { onchain: ['Na rede', 'ok', 'Lido da blockchain pelo Kiryat Scan'], 'kiryat-ident': ['Kiryat Ident', 'tp', 'Informado pelo registro de identidade'], 'kiryat-scan': ['Kiryat Scan', 'info', 'Calculado pelo Kiryat Scan'], 'onchain-metadata': ['Metadados na rede', 'ok', 'Arquivo apontado pelos metadados on-chain'] };
  var VERIF = { pending_verification: 'verificação pendente', verified: 'verificada', suspended: 'suspensa', revoked: 'revogada', unverified: 'não verificado' };
  var REASON = { identity_not_verified: 'identidade ainda não verificada', onchain_not_found: 'não existe conta neste endereço na rede', onchain_not_a_token: 'a conta neste endereço não é um mint de token', onchain_mismatch: 'os dados da rede divergem do registro de identidade', onchain_unsupported_network: 'este Scan não lê a rede deste ativo', onchain_validation_stale: 'a última conferência na rede falhou; exibindo a conferência anterior', onchain_validation_pending: 'ainda não foi possível conferir na rede', not_listed_in_registry: 'o ativo não aparece mais no registro oficial', identity_suspended: 'identidade suspensa', identity_revoked: 'identidade revogada' };
  var ROLE = { tokenProgram: 'Programa do token', mintAuthority: 'Autoridade de emissão', freezeAuthority: 'Autoridade de congelamento', updateAuthority: 'Autoridade de metadados', creator: 'Carteira criadora', program: 'Programa do cofre', pool: 'Cofre (pool)', vault: 'Conta do cofre (token)', quoteVault: 'Conta do cofre (reserva)', poolAuthority: 'Administrador do cofre', programUpgradeAuthority: 'Autoridade de upgrade do programa' };
  var FIELD = { name: 'Nome', symbol: 'Símbolo', decimals: 'Casas decimais', tokenProgram: 'Programa do token', metadataUri: 'Endereço dos metadados', metadataContent: 'Conteúdo dos metadados', mintAuthority: 'Autoridade de emissão', freezeAuthority: 'Autoridade de congelamento', verification: 'Verificação de identidade', 'issuer.id': 'Emissor', 'issuer.name': 'Nome do emissor', 'issuer.verification': 'Verificação do emissor', website: 'Site', 'logo.uri': 'Endereço do logo', logo: 'Logo', listed: 'Presença no registro', status: 'Status', validation: 'Conferência na rede' };

  function statusPill(ui, s) { var d = STATUS[s]; return d ? ui.pill(d[0], d[1], d[2]) : ui.pill(s || 'sem status', 'na'); }
  function originPill(ui, o) { var d = ORIGIN[o]; return d ? ui.pill(d[0], d[1], d[2]) : null; }
  function logoEl(ui, path, size) {
    var h = ui.h;
    /* só o caminho do próprio Scan que serve a imagem já validada; nenhum endereço externo vira <img> */
    if (typeof path === 'string' && /^\/api\/v1\/registry\/assets\/[a-z-]+\/[1-9A-HJ-NP-Za-km-z]{32,44}\/logo\?v=[0-9a-f]{16}$/.test(path)) return h('img', { src: path, alt: '', width: size, height: size, class: 'idlogo' });
    return h('span', { class: 'idlogo none', style: false, title: 'Sem logo validado' }, '∅');
  }
  function val(ui, v) { return v === null || v === undefined || v === '' ? ui.NA() : String(v); }
  function staleNote(ui, sync) {
    if (!sync || !sync.source || sync.source.state !== 'stale') return null;
    return ui.h('div', { class: 'notice' }, ui.h('strong', {}, 'Dados de identidade podem estar desatualizados. '), 'A última sincronização com o Kiryat Ident falhou' + (sync.source.lastOkAt ? '; a última bem-sucedida foi ' + ui.when(sync.source.lastOkAt).textContent : '') + '. Os dados exibidos são os da última sincronização válida.');
  }

  window.KIRYAT_PAGES = window.KIRYAT_PAGES || {};

  /* Cartão de identidade dentro da página do token. Nunca derruba a página: sem módulo configurado, devolve null. */
  /** Cartão "Pools AMM" da página do token. Só aparece quando o módulo está ligado e o mint é acompanhado. Preenche sem travar a página. */
  var PSTATUS = { POOLS_FOUND: ['Pool localizado', 'ok'], POOL_NOT_FOUND: ['POOL_NOT_FOUND · nenhum pool', 'na'], UNAVAILABLE: ['Consulta indisponível', 'bad'] };
  var OPK = { buy: 'Compra', sell: 'Venda', add_liquidity: 'Depósito de liquidez', remove_liquidity: 'Retirada de liquidez' };
  window.KIRYAT_PAGES.poolsCard = function (ui, sig, network, mint) {
    if (network !== 'solana') return null;
    var h = ui.h, card = h('section', { class: 'card', hidden: true }, h('div', { class: 'hd' }, h('h2', {}, 'Pools AMM')));
    var addr = function (a) { return ui.mono(a, '/n/solana/address/' + ui.enc(a)); };
    var quoted = function (list, prefix) { return list && list.length ? list.map(function (q) { return prefix + q.value + ' (fonte: ' + q.source + ')'; }).join(' · ') : null; };
    ui.api('/pools/tokens/' + ui.enc(mint), {}, sig).then(function (d) {
      if (!d || !d.status) return;
      var st = PSTATUS[d.status] || [d.status, 'na'];
      card.hidden = false;
      card.querySelector('.hd').append(ui.pill(st[0], st[1], d.statusMeaning), d.stale ? ui.pill('desatualizado', 'na', 'A última consulta não concluiu; os dados são da anterior.') : '');
      card.append(h('p', { class: 'muted' }, d.statusMeaning));
      (d.pools || []).forEach(function (p) {
        var r = p.reserves;
        card.append(h('h3', {}, p.protocol), ui.kv([
          ['Pool ID', addr(p.poolId)],
          ['Programa AMM', h('span', {}, addr(p.programId), ' ', ui.pill('conferido na rede', 'ok', 'O dono da conta do pool, lido na rede, é este programa.'))],
          ['Reserva do token', h('span', {}, ui.group(r.token.amount), ' · cofre ', addr(r.token.vault))],
          ['Reserva do outro ativo', h('span', {}, ui.group(r.counter.amount), ' · ', addr(r.counter.mint), ' · cofre ', addr(r.counter.vault))],
          ['Preço pelas reservas', p.price.fromReserves ? p.price.fromReserves + ' do outro ativo por token' : (p.price.fromReservesNote || ui.NA())],
          ['Preço em fonte externa', quoted(p.price.external, '') || ui.NA()],
          ['Liquidez em dólar', quoted(p.liquidityUsd, 'US$ ') || ui.NA()],
          ['Lido no slot', p.validation.slot + (p.validation.stale ? ' (leitura anterior)' : '')]
        ]));
        if (p.operations && p.operations.length) card.append(ui.table([
          { l: 'Operação', r: function (o) { return OPK[o.kind] || o.kind; } },
          { l: 'Token', r: function (o) { return h('span', { class: 'mono' }, o.tokenRaw); } },
          { l: 'Outro ativo', r: function (o) { return h('span', { class: 'mono' }, o.counterRaw); } },
          { l: 'Preço', r: function (o) { return o.price || '—'; } },
          { l: 'Transação', r: function (o) { return ui.mono(o.signature, '/n/solana/tx/' + ui.enc(o.signature)); } }
        ], p.operations, ''));
      });
      var a = d.assets;
      if (a) card.append(h('h3', {}, 'Onde está o supply'), ui.kv([
        ['Liquidez em pools AMM', ui.group(a.poolLiquidity.amount)],
        ['Cofre da plataforma (não é liquidez de negociação)', ui.group(a.platformVaultReserves.amount)],
        ['Carteiras', ui.group(a.walletBalances.amount)],
        ['Outros programas / não classificado', ui.group(a.otherPrograms.amount) + ' / ' + ui.group(a.unknownOwners.amount)],
        ['Contas não examinadas', ui.group(a.notExamined.amount)],
        ['Supply total', ui.group(a.totalSupply.amount)]
      ]), h('p', { class: 'muted' }, a.note));
      if (d.rejected && d.rejected.length) card.append(h('p', { class: 'muted' }, d.rejected.length + ' indicação(ões) de fonte externa recusada(s) na conferência on-chain.'));
      card.append(h('p', { class: 'muted' }, d.notice));
    }).catch(function () { /* módulo desligado ou mint não acompanhado: o cartão não aparece */ });
    return card;
  };

  /** Cartão "Preço" da página do token: os cinco indicadores, lado a lado e sem misturar. Aparece só com o motor ligado e mint acompanhado. */
  var PRSTATE = { PRICE_AVAILABLE: ['Preço disponível', 'ok'], PRICE_UNAVAILABLE: ['Preço indisponível', 'na'], STALE_PRICE: ['Preço desatualizado', 'bad'], LOW_LIQUIDITY: ['Liquidez baixa', 'bad'], PRICE_DISPUTED: ['Preço em disputa', 'bad'] };
  var REL = { high: 'alta', medium: 'média', low: 'baixa', none: 'sem dado' };
  window.KIRYAT_PAGES.priceCard = function (ui, sig, network, mint) {
    if (network !== 'solana') return null;
    var h = ui.h, card = h('section', { class: 'card', hidden: true }, h('div', { class: 'hd' }, h('h2', {}, 'Preço')));
    var usd = function (x) { return x && x.usd !== null && x.usd !== undefined ? 'US$ ' + ui.group(x.usd) : null; };
    var line = function (x, empty) { return x ? h('span', {}, usd(x) || 'sem valor em dólar', ' ', ui.pill('confiabilidade ' + (REL[x.reliability] || x.reliability), x.reliability === 'high' ? 'ok' : x.reliability === 'none' ? 'na' : 'na', (x.reasons || []).join(' · ')), h('small', { class: 'muted' }, ' ' + x.method + ' · ' + x.source + (x.timestamp ? ' · ' + ui.when(x.timestamp) : ''))) : h('span', { class: 'muted' }, empty); };
    ui.api('/price/tokens/' + ui.enc(mint), {}, sig).then(function (d) {
      if (!d || !d.state) return;
      var st = PRSTATE[d.state] || [d.state, 'na'];
      card.hidden = false;
      card.querySelector('.hd').append(ui.pill(st[0], st[1], d.stateMeaning));
      card.append(h('p', { class: 'muted' }, d.stateMeaning));
      var m = d.marketPrice, c = d.circulatingSupply;
      card.append(ui.kv([
        ['Preço de referência (política do cofre)', line(d.referencePrice, 'Este token não tem política de preço gravada em contrato.')],
        ['Preço de mercado (pools conferidos)', line(m, 'Sem preço de mercado: ' + (d.stateReasons || []).join(', '))],
        ['Valor das reservas verificadas', line(d.reserveValue, 'Nenhuma reserva conferida na rede.')],
        ['Liquidez de pool', line(d.poolLiquidity, ui.NA())],
        ['Supply em circulação', c ? h('span', {}, ui.group(c.amount), c.complete ? '' : ' (incompleto)', h('small', { class: 'muted' }, ' ' + c.method)) : ui.NA()]
      ]));
      var qs = ((d.usdQuotes || {}).sources || []).map(function (s) { return s.id; });
      if (qs.length) card.append(h('p', { class: 'muted' }, 'Cotações em dólar: ' + qs.join(', ') + ((d.attribution || []).length ? ' · ' + d.attribution.join(' · ') : '')));
      if (m) card.append(h('p', { class: 'muted' }, 'À vista US$ ' + m.spotUsd + (m.twapUsd ? ' · média no tempo US$ ' + m.twapUsd : ' · sem média no tempo (histórico insuficiente)') + (m.flags && m.flags.length ? ' · alertas: ' + m.flags.map(function (f) { return f.code; }).join(', ') : '')));
      card.append(h('p', { class: 'muted' }, d.notice));
    }).catch(function () { /* motor desligado ou mint não acompanhado */ });
    return card;
  };

  /** Cartão "Kiryat Global Price": o que o Scan leu das contas do cofre e, se existir, o feed on-chain ao lado. */
  var GPSTATUS = { COVERED: ['Coberto', 'ok'], UNDERCOVERED: ['Cobertura abaixo de 100%', 'bad'], NO_CIRCULATION: ['Sem circulação', 'na'], UNVERIFIED: ['Não verificado', 'na'], STALE: ['Dado vencido', 'bad'], UNAVAILABLE: ['Indisponível', 'na'] };
  var GPREASON = { RESERVE_NOT_OFFICIAL_USD: 'A reserva do cofre não é USDC/USDT oficial.', RESERVE_VAULT_FROZEN: 'A conta de reserva está congelada.', REDEMPTION_NOT_ONE_TO_ONE: 'O resgate no cofre não é de 1 token por 1 dólar (a venda desconta taxa); por isso nenhum valor de resgate é publicado.', NO_TOKENS_IN_CIRCULATION: 'Nenhum token saiu do cofre ainda.', COVERAGE_BELOW_100: 'A reserva em dólar é menor que a circulação.', FEED_INACTIVE: 'O feed foi desativado pela autoridade.', DATA_OLDER_THAN_MAX_AGE: 'O feed passou da idade máxima sem atualização.', NO_VAULT_FOR_THIS_MINT: 'Este token não tem cofre na plataforma.' };
  window.KIRYAT_PAGES.globalPriceCard = function (ui, sig, network, mint) {
    if (network !== 'solana') return null;
    var h = ui.h, card = h('section', { class: 'card', hidden: true }, h('div', { class: 'hd' }, h('h2', {}, 'Kiryat Global Price')));
    var addr = function (a) { return a ? ui.mono(a, '/n/solana/address/' + ui.enc(a)) : null; };
    var num = function (v, suffix) { return v === null || v === undefined ? null : ui.group(v) + (suffix || ''); };
    ui.api('/tokens/' + ui.enc(mint) + '/global-price', {}, sig).then(function (d) {
      if (!d || !d.hasVault) return; // sem cofre não há o que mostrar aqui
      var st = GPSTATUS[d.status] || [d.status, 'na'], why = GPREASON[d.statusReason] || d.statusReason;
      card.hidden = false;
      card.querySelector('.hd').append(ui.pill(st[0], st[1], why || ''));
      if (why) card.append(h('p', { class: 'muted' }, why));
      card.append(ui.kv([
        ['Emitido', num(d.totalSupply)],
        ['Travado no cofre', num(d.lockedInPool)],
        ['Disponível para venda', num(d.availableForSale)],
        ['Circulante (emitido − travado)', num(d.circulating)],
        ['Reserva no cofre', d.reserveAmount === null ? null : ui.group(d.reserveAmount) + (d.reserveAsset ? ' ' + d.reserveAsset : '')],
        ['Reserva em dólar (pela cotação)', d.reserveUsd === null ? h('span', { class: 'muted' }, 'sem cotação') : 'US$ ' + ui.group(d.reserveUsd)],
        ['Cobertura (reserva ÷ circulante)', num(d.coveragePercent, '%')],
        ['Valor de resgate', d.redemptionValueUsd === null ? h('span', { class: 'muted' }, 'não publicado') : 'US$ ' + d.redemptionValueUsd],
        ['Slot da leitura', d.slot === null ? null : ui.group(String(d.slot))],
        ['Conta do cofre', addr(d.accounts.vault)],
        ['Conta dos tokens travados', addr(d.accounts.lockedTokens)],
        ['Conta da reserva', addr(d.accounts.reserve)],
        ['Ativo da reserva (mint)', addr(d.accounts.reserveMint)]
      ]));
      var f = d.feed;
      if (f) {
        var fs = GPSTATUS[f.status] || [f.status, 'na'];
        card.append(h('h3', {}, 'Feed on-chain (programa kiryat_price) ', ui.pill(fs[0], fs[1], GPREASON[f.statusReason] || f.statusReason || ''), ' ', ui.pill(f.matchesScanReading ? 'igual à leitura do Scan' : 'diferente da leitura do Scan', f.matchesScanReading ? 'ok' : 'bad')));
        card.append(ui.kv([
          ['Conta do feed', addr(f.account)],
          ['Circulante no feed', num(f.circulating)],
          ['Reserva no feed', f.reserveAmount === null ? null : ui.group(f.reserveAmount) + (d.reserveAsset ? ' ' + d.reserveAsset : '')],
          ['Cobertura no feed', num(f.coveragePercent, '%')],
          ['Valor de resgate no feed', f.redemptionValueUsd === null ? h('span', { class: 'muted' }, 'não publicado') : 'US$ ' + f.redemptionValueUsd],
          ['Slot do feed', ui.group(String(f.slot)) + ' (há ' + f.ageSlots + ' slots; validade ' + f.maxAgeSlots + ')']
        ]));
      } else card.append(h('p', { class: 'muted' }, d.feedProgramConfigured ? 'Este token ainda não tem feed registrado no programa kiryat_price.' : 'O programa kiryat_price ainda não está publicado nesta rede; os valores acima são a leitura direta do cofre feita pelo Scan.'));
      card.append(h('p', { class: 'muted' }, d.notice));
    }).catch(function () { /* módulo desligado ou mint não acompanhado */ });
    return card;
  };

  window.KIRYAT_PAGES.identityCard = async function (ui, sig, network, mint) {
    var h = ui.h, d;
    try { d = await ui.api('/registry/assets/' + ui.enc(network) + '/' + ui.enc(mint), {}, sig); } catch (e) { return null; }
    if (!d || !d.status) return null;
    var a = d.identified, st = STATUS[d.status] || [d.status, 'na', ''];
    var card = h('section', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Identidade Kiryat'), statusPill(ui, d.status), h('span', { class: 'sp' }), a ? h('a', { href: '/identified' }, 'todos os identificados →') : null));
    card.append(h('p', { class: 'muted' }, st[2]));
    if (!a) { card.append(h('p', { class: 'muted' }, d.identity && d.identity.state === 'error' ? 'O registro de identidade não respondeu agora; isso não significa que o ativo não tenha identidade.' : 'Nenhum dado de identidade a exibir.')); return card; }
    if (a.reasons && a.reasons.length) card.append(h('div', { class: 'notice' + (d.status === 'SUSPENDED' ? ' bad' : '') }, a.reasons.map(function (r) { return REASON[r] || r; }).join(' · '), a.identity.statusReason ? h('small', {}, 'Motivo informado pelo Kiryat Ident: ' + a.identity.statusReason) : null));
    var on = a.onchain || {}, id = a.identity, iss = id.issuer;
    var nameV = on.name || id.name, symV = on.symbol || id.symbol;
    card.append(h('div', { class: 'idhead' }, logoEl(ui, a.logo && a.logo.state === 'ok' ? a.logo.path : null, 56),
      h('div', {}, h('div', { class: 'idname' }, val(ui, nameV), ' ', originPill(ui, on.name ? 'onchain' : id.name ? 'kiryat-ident' : null)), h('div', { class: 'muted' }, val(ui, symV), ' ', originPill(ui, on.symbol ? 'onchain' : id.symbol ? 'kiryat-ident' : null)),
        a.logo && a.logo.state === 'ok' ? h('small', { class: 'muted' }, 'Logo: ', originPill(ui, a.logo.origin), ' sha256 ' + a.logo.sha256.slice(0, 12) + '…') : h('small', { class: 'muted' }, 'Sem logo validado'))));
    card.append(h('h3', {}, 'Emissor'), iss ? ui.kv([
      ['Nome', h('span', {}, val(ui, iss.name), ' ', originPill(ui, 'kiryat-ident'))],
      ['Tipo', iss.subjectType === 'legal_entity' ? 'Pessoa jurídica' : iss.subjectType === 'natural_person' ? 'Pessoa física' : ui.NA()],
      ['Verificação do emissor', VERIF[iss.verification] || iss.verification],
      ['Domínios verificados', iss.verifiedDomains && iss.verifiedDomains.length ? iss.verifiedDomains.join(', ') : 'nenhum'],
      ['Identidade atestada', iss.identityAttestations && iss.identityAttestations.length ? iss.identityAttestations.map(function (x) { return x.provider + (x.level ? ' (' + x.level + ')' : ''); }).join(', ') : 'não'],
      ['Cadastrado via', iss.registeredVia || ui.NA()],
      ['Verificação da identidade do token', VERIF[id.verification] || id.verification],
      ['Registrado em', id.registeredAt ? ui.when(id.registeredAt) : ui.NA()]
    ]) : h('p', { class: 'muted' }, 'O registro não informa emissor.'));
    card.append(h('h3', {}, 'Rede × registro de identidade'), ui.table([
      { l: 'Campo', r: function (c) { return FIELD[c.field] || c.field; } },
      { l: 'Na rede', r: function (c) { return h('span', { class: 'mono' }, val(ui, c.onchain)); } },
      { l: 'No Kiryat Ident', r: function (c) { return h('span', { class: 'mono' }, val(ui, c.ident)); } },
      { l: 'Confere', r: function (c) { return c.match === true ? ui.pill('sim', 'ok') : c.match === false ? ui.pill('diverge', 'bad') : ui.pill('sem comparação', 'na', 'Um dos lados não informa este campo'); } }
    ], a.comparison || [], a.validation.state === 'unsupported_network' ? 'Este Scan não lê a rede deste ativo.' : 'Ainda não foi possível ler o ativo na rede.'));
    if (a.onchainStale) card.append(h('p', { class: 'muted' }, 'A leitura da rede exibida é da sincronização anterior (a última tentativa falhou).'));
    card.append(h('h3', {}, 'Contratos e endereços associados'), ui.table([
      { l: 'Papel', r: function (x) { return ROLE[x.role] || x.label || x.role; } },
      { l: 'Endereço', r: function (x) { return ui.mono(x.address, '/n/' + ui.enc(network) + '/address/' + ui.enc(x.address)); } },
      { l: 'Origem', r: function (x) { return originPill(ui, x.origin); } },
      { l: 'Vínculo', r: function (x) { return x.origin === 'onchain' ? 'lido da rede pelo Scan' : x.verified === true ? 'verificado pelo Ident' : 'informado pelo Ident; não conferido pelo Scan'; } }
    ], a.related || [], 'Nenhum endereço associado.'));
    var hist = (a.history || []).slice(-12).reverse();
    card.append(h('h3', {}, 'Histórico de alterações'), ui.table([
      { l: 'Quando', r: function (e) { return ui.when(e.at); } },
      { l: 'Origem', r: function (e) { return originPill(ui, e.origin); } },
      { l: 'O que mudou', r: function (e) { return FIELD[e.field] || e.field; } },
      { l: 'De', r: function (e) { return h('span', { class: 'mono' }, e.from === null ? '—' : e.field === 'status' ? (STATUS[e.from] || [e.from])[0] : String(e.from).slice(0, 60)); } },
      { l: 'Para', r: function (e) { return h('span', { class: 'mono' }, e.to === null ? '—' : e.field === 'status' ? (STATUS[e.to] || [e.to])[0] : String(e.to).slice(0, 60)); } }
    ], hist, 'Sem alterações registradas.'));
    card.append(h('p', { class: 'muted' }, 'Última sincronização: ', ui.when(a.lastSyncedAt), ' · ', DISCLAIMER));
    return card;
  };

  /* Página /identified — tokens do registro oficial que o Scan sincronizou e conferiu na rede. */
  window.KIRYAT_PAGES.identified = async function (ui, sig, q) {
    var h = ui.h, status = q.get('status') || '', d;
    var root = h('div', {}, h('div', { class: 'title' }, h('h1', {}, 'Tokens identificados')));
    try { d = await ui.api('/registry/identified', status ? { status: status, limit: 50 } : { limit: 50 }, sig); }
    catch (e) {
      if (e.code === 'not_configured') { root.append(h('div', { class: 'card' }, h('h2', {}, 'Identidade não habilitada'), h('p', { class: 'muted' }, 'Este servidor não está ligado ao Kiryat Ident. Os tokens continuam consultáveis pela rede, sem dados de identidade.'))); return root; }
      throw e;
    }
    root.append(h('div', { class: 'notice' }, h('strong', {}, 'Como ler. '), 'Estes ativos estão no registro do Kiryat Ident e foram conferidos na Solana pelo próprio Kiryat Scan. Nome e símbolo exibidos são os que estão na rede. ', DISCLAIMER));
    var sn = staleNote(ui, d.sync); if (sn) root.append(sn);
    var opts = [['', 'Todos']].concat(['VERIFIED_BY_KIRYAT', 'IDENTIFIED', 'UNVERIFIED', 'SUSPENDED'].map(function (s) { return [s, STATUS[s][0] + ' (' + ((d.sync.counts || {})[s] || 0) + ')']; }));
    root.append(h('div', { class: 'row' }, opts.map(function (o) { return h('a', { href: o[0] ? '/identified?status=' + o[0] : '/identified', class: 'pill ' + (status === o[0] ? 'ok' : 'info') }, o[1]); })));
    root.append(h('div', { class: 'card' }, ui.table([
      { l: '', r: function (x) { return logoEl(ui, x.logo, 28); } },
      { l: 'Token', r: function (x) { return h('a', { href: '/n/' + ui.enc(x.network) + '/token/' + ui.enc(x.mintAddress) }, (x.symbol.value || ui.short(x.mintAddress)) + (x.name.value ? ' · ' + x.name.value : '')); } },
      { l: 'Status', r: function (x) { return statusPill(ui, x.status); } },
      { l: 'Emissor', r: function (x) { return x.issuer ? val(ui, x.issuer.name) + ' (' + (VERIF[x.issuer.verification] || x.issuer.verification) + ')' : ui.NA(); } },
      { l: 'Rede', r: function (x) { return x.network; } },
      { l: 'Mint', r: function (x) { return h('span', { class: 'mono', title: x.mintAddress }, ui.short(x.mintAddress)); } },
      { l: 'Conferência', r: function (x) { return (REASON[x.reasons[0]] || (x.validation === 'valid' ? 'conferido na rede' : x.validation)) + (x.stale ? ' (leitura anterior)' : ''); } }
    ], d.items, 'Nenhum token nesta situação.')));
    var lr = d.sync.lastRun;
    root.append(h('p', { class: 'muted' }, lr ? ['Última sincronização: ', ui.when(lr.finishedAt), lr.ok ? ' · ' + lr.synced + ' ativo(s) sincronizado(s)' + (lr.rejected.length ? ' · ' + lr.rejected.length + ' item(ns) recusado(s) por estar fora do contrato' : '') : ' · falhou (' + lr.error + ')'] : 'Ainda não sincronizado.'));
    return root;
  };
})();
