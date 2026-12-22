/* Kiryat — página /wallet (conexão com carteiras externas).
   O Scan é somente leitura: aqui só se CONECTA (lê endereço público e rede), troca de rede e pede a assinatura de UMA mensagem de prova de controle.
   Esta página NÃO assina nem envia transações e não tem campo para seed phrase/chave. A assinatura acontece SEMPRE na carteira.
   Nada é enviado ao servidor do Scan: o endereço só vai ao Portfólio local (armazenamento do navegador) se o usuário clicar. */
(function () {
  'use strict';
  var W = window.KiryatWallet;
  var PF_KEY = 'kiryat-pf-v1';
  var KNOWN = { 'io.metamask': 'MetaMask', 'io.metamask.flask': 'MetaMask Flask', 'com.okex.wallet': 'OKX Wallet', 'io.rabby': 'Rabby', 'com.coinbase.wallet': 'Coinbase Wallet', 'app.phantom': 'Phantom' };
  var NETNAME = { solana: 'Solana' };

  function hex(str) { var b = new TextEncoder().encode(str); var s = '0x'; for (var i = 0; i < b.length; i++) s += (b[i] < 16 ? '0' : '') + b[i].toString(16); return s; }
  function nonce() { var a = new Uint8Array(12); crypto.getRandomValues(a); var s = ''; for (var i = 0; i < a.length; i++) s += (a[i] < 16 ? '0' : '') + a[i].toString(16); return s; }
  function b64(u8) { var s = ''; for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]); return btoa(s); }
  function keyStr(k) { var s = k && k.toString ? String(k.toString()) : ''; return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) ? s : null; }

  // ───────── descoberta (EIP-6963 + objetos injetados conhecidos); não pede permissão nenhuma ─────────
  function discover() {
    return new Promise(function (resolve) {
      var found = {};
      var on = function (ev) {
        var d = ev && ev.detail; if (!d || !d.provider || !d.info || typeof d.provider.request !== 'function') return;
        if (W.exportsKeys(d.provider)) return;
        var id = String(d.info.rdns || d.info.uuid || d.info.name);
        found[id] = { id: id, name: KNOWN[d.info.rdns] || String(d.info.name || id).slice(0, 40), family: 'evm', evm: d.provider, kind: 'extension' };
      };
      window.addEventListener('eip6963:announceProvider', on);
      try { window.dispatchEvent(new CustomEvent('eip6963:requestProvider')); } catch (e) { /* sem suporte */ }
      setTimeout(function () {
        window.removeEventListener('eip6963:announceProvider', on);
        var list = Object.keys(found).map(function (k) { return found[k]; });
        var eth = window.ethereum;
        if (eth && typeof eth.request === 'function' && !W.exportsKeys(eth) && !list.some(function (w) { return w.evm === eth; })) list.push({ id: 'injected-evm', name: eth.isMetaMask ? 'MetaMask' : 'Carteira EVM (injetada)', family: 'evm', evm: eth, kind: 'extension' });
        var okx = window.okxwallet;
        if (okx && !W.exportsKeys(okx) && !list.some(function (w) { return w.id === 'com.okex.wallet'; })) {
          if (typeof okx.request === 'function') list.push({ id: 'okx-legacy', name: 'OKX Wallet', family: 'evm', evm: okx, kind: 'extension' });
        }
        if (okx && okx.solana && typeof okx.solana.connect === 'function' && !W.exportsKeys(okx.solana)) list.push({ id: 'okx-solana', name: 'OKX Wallet (Solana)', family: 'solana', sol: okx.solana, kind: 'extension' });
        var v = window.verumWallet;
        if (v && (v.custody === undefined || v.custody === 'self')) {
          if (v.evm && typeof v.evm.request === 'function' && !W.exportsKeys(v.evm)) list.push({ id: 'verum-evm', name: 'Verum Wallet', family: 'evm', evm: v.evm, kind: 'app', contractOnly: true });
          if (v.solana && typeof v.solana.connect === 'function' && !W.exportsKeys(v.solana)) list.push({ id: 'verum-solana', name: 'Verum Wallet (Solana)', family: 'solana', sol: v.solana, kind: 'app', contractOnly: true });
        }
        var sol = window.solana;
        if (sol && typeof sol.connect === 'function' && !W.exportsKeys(sol)) list.push({ id: 'injected-solana', name: sol.isPhantom ? 'Phantom' : 'Carteira Solana (injetada)', family: 'solana', sol: sol, kind: 'extension' });
        resolve(list);
      }, 250);
    });
  }

  window.KIRYAT_PAGES = window.KIRYAT_PAGES || {};
  window.KIRYAT_PAGES.wallet = async function (ui, sig) {
    var h = ui.h, NA = ui.NA, pill = ui.pill;
    var nets = []; try { nets = await ui.networks(sig); } catch (e) { nets = []; }
    var st = { wallets: null, conn: null, busy: false, msg: null, err: null, signed: null, offs: [] };
    var root = h('div', {});
    var netLabel = function (id) { var n = nets.find(function (x) { return x.networkId === id; }); return n ? n.name : NETNAME[id] || id; };
    var cleanup = function () { st.offs.forEach(function (f) { try { f(); } catch (e) { /* ignora */ } }); st.offs = []; };

    function note(text, cls) { return h('div', { class: 'notice ' + (cls || '') }, text); }
    function fail(e) { var n = W.normalizeError(e); st.err = n; st.busy = false; draw(); }

    async function readChain(c) {
      if (c.family === 'evm') { var raw = await c.evm.request({ method: 'eth_chainId' }); return { raw: String(raw), networkId: W.networkByChainId(raw) }; }
      return { raw: null, networkId: null };
    }
    function drop(reason) { cleanup(); st.conn = null; st.signed = null; st.msg = null; ui.toast(reason); draw(); }

    async function connect(w) {
      st.err = null; st.busy = true; draw();
      try {
        var c = { w: w, family: w.family, evm: w.evm, sol: w.sol, account: null, accounts: [], chain: { raw: null, networkId: null } };
        if (w.family === 'evm') {
          var accs = await w.evm.request({ method: 'eth_requestAccounts' });
          c.accounts = (Array.isArray(accs) ? accs : []).filter(function (a) { return /^0x[0-9a-fA-F]{40}$/.test(a); });
          if (!c.accounts.length) throw { code: 4001 };
          c.account = c.accounts[0]; c.chain = await readChain(c);
          var reg = function (ev, fn) { if (w.evm.on) { w.evm.on(ev, fn); st.offs.push(function () { (w.evm.removeListener || w.evm.off || function () {}).call(w.evm, ev, fn); }); } };
          reg('accountsChanged', function (a) { var l = (Array.isArray(a) ? a : []).filter(function (x) { return /^0x[0-9a-fA-F]{40}$/.test(x); }); if (!l.length) return drop('A carteira removeu o acesso às contas.'); c.accounts = l; if (l.indexOf(c.account) < 0) c.account = l[0]; st.signed = null; ui.toast('Conta alterada na carteira.'); draw(); });
          reg('chainChanged', function (raw) { c.chain = { raw: String(raw), networkId: W.networkByChainId(raw) }; ui.toast('Rede alterada na carteira.'); draw(); });
          reg('disconnect', function () { drop('A carteira encerrou a conexão.'); });
        } else {
          var r = await w.sol.connect();
          var k = keyStr((r && r.publicKey) || w.sol.publicKey);
          if (!k) throw { message: 'A carteira não informou um endereço Solana válido.' };
          c.account = k; c.accounts = [k];
          if (w.sol.on) { var f = function (p) { var nk = keyStr(p); if (!nk) return drop('A carteira removeu o acesso à conta.'); c.account = nk; c.accounts = [nk]; st.signed = null; draw(); }; w.sol.on('accountChanged', f); st.offs.push(function () { (w.sol.off || w.sol.removeListener || function () {}).call(w.sol, 'accountChanged', f); }); var g = function () { drop('A carteira encerrou a conexão.'); }; w.sol.on('disconnect', g); st.offs.push(function () { (w.sol.off || w.sol.removeListener || function () {}).call(w.sol, 'disconnect', g); }); }
        }
        st.conn = c; st.busy = false; st.signed = null; st.msg = null; draw();
      } catch (e) { fail(e); }
    }
    async function disconnect() {
      var c = st.conn; if (!c) return;
      try { if (c.family === 'evm') await c.evm.request({ method: 'wallet_revokePermissions', params: [{ eth_accounts: {} }] }); else await c.sol.disconnect(); } catch (e) { /* a carteira pode não suportar: a sessão local é encerrada de qualquer forma */ }
      cleanup(); st.conn = null; st.signed = null; st.msg = null; st.err = null; ui.toast('Desconectado. Para revogar o acesso por completo, remova este site nas permissões da carteira.'); draw();
    }
    async function switchTo(networkId) {
      var c = st.conn; st.err = null; st.busy = true; draw();
      try { await c.evm.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: W.chainIdOf(networkId) }] }); c.chain = await readChain(c); if (c.chain.networkId !== networkId) throw { kind: 'failed' }; st.busy = false; draw(); } catch (e) { fail(e); }
    }
    function prepareMessage() {
      var c = st.conn; var label = c.family === 'solana' ? 'Solana (cluster não informado pela carteira)' : c.chain.networkId ? netLabel(c.chain.networkId) : 'Rede ' + (c.chain.raw || 'desconhecida');
      st.msg = W.buildLoginMessage({ domain: location.host || 'localhost', address: c.account, networkLabel: label, nonce: nonce(), issuedAt: new Date().toISOString() });
      st.signed = null; st.err = null; draw();
    }
    async function signMsg() {
      var c = st.conn; st.err = null; st.busy = true; draw();
      try {
        var text = W.assertSafeMessage(st.msg);
        if (c.family === 'evm') {
          var s = await c.evm.request({ method: 'personal_sign', params: [hex(text), c.account] });
          if (typeof s !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(s)) throw { kind: 'failed' };
          st.signed = { sig: s, enc: 'hex' };
        } else {
          if (typeof c.sol.signMessage !== 'function') throw { kind: 'unsupported' };
          var r = await c.sol.signMessage(new TextEncoder().encode(text), 'utf8');
          var u = r && r.signature ? r.signature : r;
          if (!(u instanceof Uint8Array) || u.length !== 64) throw { kind: 'failed' };
          st.signed = { sig: b64(u), enc: 'base64' };
        }
        st.busy = false; draw();
      } catch (e) { fail(e); }
    }
    function watch() {
      var c = st.conn; var net = c.family === 'solana' ? 'solana' : c.chain.networkId;
      if (!net) { ui.toast('Rede não reconhecida pelo Kiryat: não dá para observar este endereço.'); return; }
      var s = ui.LS.get(PF_KEY, null); if (!s || s.v !== 1 || !Array.isArray(s.items)) return ui.toast('Abra a página Portfólio uma vez antes de adicionar endereços.');
      if (s.items.some(function (i) { return i.network === net && i.address.toLowerCase() === c.account.toLowerCase(); })) return ui.toast('Este endereço já está no Portfólio.');
      s.items.push({ network: net, address: c.account, label: c.w.name, favorite: false, tokens: [], addedAt: Date.now() });
      ui.LS.set(PF_KEY, s); ui.toast('Endereço público adicionado ao Portfólio (somente leitura).');
    }
    function copy(text) { if (navigator.clipboard) navigator.clipboard.writeText(text).then(function () { ui.toast('Copiado.'); }, function () { ui.toast('Não foi possível copiar.'); }); }

    // ───────── telas ─────────
    function principles() {
      return h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Conexão com carteiras externas'), pill('autocustódia', 'ok')),
        h('ul', { class: 'warns' },
          h('li', {}, 'Suas chaves privadas ficam na carteira: toda assinatura acontece lá, nunca aqui.'),
          h('li', {}, 'O Kiryat nunca pede nem recebe seed phrase ou chave privada — esta página nem tem campo para isso.'),
          h('li', {}, 'Conectar só revela o endereço público e a rede. Não autoriza movimentar fundos.'),
          h('li', {}, 'O Scan é somente leitura: aqui não há assinatura nem envio de transações.')));
    }
    function walletList() {
      var ws = st.wallets;
      if (!ws) return h('div', { class: 'card empty' }, 'Procurando carteiras…');
      var rows = ws.map(function (w) {
        return h('div', { class: 'wl-row' }, h('div', {}, h('strong', {}, w.name), ' ', pill(w.family === 'evm' ? 'EVM' : 'Solana', 'info'), ' ', w.contractOnly ? pill('interface a confirmar', 'warn', 'Segue o contrato esperado da Verum Wallet; ainda não confirmado com a carteira real.') : null), h('button', { disabled: st.busy || !!st.conn, onclick: function () { connect(w); } }, 'Conectar'));
      });
      var extra = h('div', { class: 'muted' }, 'WalletConnect e Trezor precisam do SDK correspondente, carregado pela aplicação anfitriã (o Kiryat não embute dependências externas); não aparecem nesta página.');
      return h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Carteiras detectadas'), h('span', { class: 'sp' }), h('button', { onclick: refresh }, 'Procurar de novo')),
        rows.length ? h('div', {}, rows) : note('Nenhuma carteira detectada neste navegador. Instale uma extensão compatível (MetaMask, OKX Wallet, Phantom…) ou abra a Verum Wallet e recarregue a página.', 'na'), extra);
    }
    function sessionView() {
      var c = st.conn; if (!c) return null;
      var net = c.family === 'solana' ? null : c.chain.networkId;
      var same = nets.filter(function (n) { return n.family === c.family; });
      var compat = ui.table([
        { l: 'Rede', r: function (n) { return h('span', {}, n.name, n.networkId === net ? ' ' : '', n.networkId === net ? pill('rede atual da carteira', 'ok') : null); } },
        { l: 'Compatível', r: function () { return pill('sim', 'ok'); } },
        { l: '', r: function (n) { return c.family === 'evm' && n.networkId !== net && W.chainIdOf(n.networkId) ? h('button', { disabled: st.busy, onclick: function () { switchTo(n.networkId); } }, 'Trocar para esta rede') : null; } }
      ], same, 'Nenhuma rede desta família.');
      var netText = c.family === 'solana' ? NA('A Solana não expõe o cluster da carteira de forma padronizada') : net ? h('span', {}, netLabel(net), ' ', h('span', { class: 'muted' }, '(chainId ' + parseInt(c.chain.raw, 16) + ')')) : h('span', {}, pill('rede não reconhecida pelo Kiryat', 'warn'), ' ', h('span', { class: 'muted' }, 'chainId ' + c.chain.raw));
      var card = h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Carteira conectada'), pill('somente leitura', 'ok'), h('span', { class: 'sp' }), h('button', { onclick: disconnect }, 'Desconectar')),
        ui.kv([['Carteira', c.w.name], ['Endereço público', h('span', {}, ui.mono(c.account, net || c.family === 'solana' ? '/n/' + (net || 'solana') + '/address/' + encodeURIComponent(c.account) : undefined), ' ', h('button', { onclick: function () { copy(c.account); } }, 'Copiar'))], ['Rede detectada', netText], ['Contas liberadas', String(c.accounts.length)], ['Permissão de movimentar fundos', pill('nenhuma concedida por esta página', 'ok')]]),
        h('div', { class: 'row' }, h('button', { onclick: watch }, 'Observar no Portfólio'), h('span', { class: 'muted' }, 'Guarda só o endereço público, neste navegador.')));
      var comp = h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Compatibilidade')), c.w.contractOnly ? note('Esta carteira segue o contrato de interface esperado e ainda não foi confirmada com a carteira real.') : null, compat, c.family === 'evm' ? h('p', { class: 'muted' }, 'A troca de rede é pedida à carteira. Se ela não conhecer a rede, adicione-a na própria carteira.') : null);
      var sign = h('div', { class: 'card' }, h('div', { class: 'hd' }, h('h2', {}, 'Provar controle da conta (assinar mensagem)')),
        h('p', { class: 'muted' }, 'Assinar uma mensagem prova que você controla o endereço e não move fundos. A carteira mostrará o mesmo texto e você decide lá.'),
        st.msg ? h('pre', { class: 'wl-msg', tabindex: '0', 'aria-label': 'Mensagem que será assinada' }, st.msg) : null,
        h('div', { class: 'row' }, st.msg ? h('button', { disabled: st.busy, onclick: signMsg }, st.busy ? 'Aguardando a carteira…' : 'Pedir assinatura à carteira') : h('button', { onclick: prepareMessage }, 'Preparar mensagem'), st.msg ? h('button', { disabled: st.busy, onclick: prepareMessage }, 'Gerar outra') : null),
        st.signed ? h('div', {}, note('Assinatura recebida da carteira. Quem pediu a prova (o serviço de login) deve verificá-la; esta página não envia a assinatura a lugar nenhum.', ''), h('div', { class: 'mono wl-sig' }, st.signed.sig), h('button', { onclick: function () { copy(st.signed.sig); } }, 'Copiar assinatura')) : null);
      return h('div', {}, card, comp, sign);
    }
    function draw() {
      root.replaceChildren.apply(root, [principles(), st.err ? h('div', { class: 'notice ' + (st.err.kind === 'rejected' ? 'na' : 'bad'), role: 'alert' }, st.err.message, st.err.code !== null ? h('small', {}, 'código: ' + st.err.code) : null) : null, st.conn ? null : walletList(), sessionView()].filter(function (n) { return n !== null && n !== undefined; }));
    }
    async function refresh() { st.wallets = null; draw(); st.wallets = await discover(); draw(); }
    draw();
    st.wallets = await discover(); draw();
    return root;
  };
})();
