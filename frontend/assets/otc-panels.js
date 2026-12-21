/* Painéis da Mesa OTC (movidos do painel.html): Swap + Comprar/Vender (pool) + Saque.
   Carregado no fim do <body> do index.html. Depende de wallet-actions.js, env.js e i18n.js. */

// ===== Saque =====
(function () {
        'use strict';
        var $ = function (id) { return document.getElementById(id); };
        var WA = window.WalletActions;
        function msg(txt, ok) { var e = $('sqMsg'); if (!e) return; e.textContent = txt; e.style.color = ok === false ? '#ff8a8a' : (ok ? '#7cf0a0' : ''); return e; }
        function selType() { var r = document.querySelector('input[name="sqType"]:checked'); return r ? r.value : 'sol'; }
        function shortAddr(a) { return a.slice(0, 4) + '…' + a.slice(-4); }
        Array.prototype.forEach.call(document.querySelectorAll('input[name="sqType"]'), function (r) {
          r.addEventListener('change', function () { $('sqMint').style.display = selType() === 'spl' ? '' : 'none'; });
        });
        $('sqConnect').addEventListener('click', async function () {
          try { var a = await WA.connect(); $('sqConnect').textContent = '🟢 ' + shortAddr(a); msg('Carteira conectada: ' + a, true); }
          catch (e) { msg((e && e.message) || String(e), false); }
        });
        $('sqSend').addEventListener('click', async function () {
          try {
            if (!WA.address()) { await WA.connect(); $('sqConnect').textContent = '🟢 ' + shortAddr(WA.address()); }
            var amount = $('sqAmount').value, to = $('sqTo').value.trim();
            $('sqSend').disabled = true; msg('Enviando… confirme na sua carteira.', true);
            var r = selType() === 'sol'
              ? await WA.transferSol({ amount: amount, to: to })
              : await WA.transferToken({ mint: $('sqMint').value.trim(), amount: amount, to: to });
            var e = msg('Saque enviado! ', true);
            var link = document.createElement('a'); link.href = r.explorer; link.target = '_blank'; link.rel = 'noopener';
            link.textContent = 'ver no Explorer'; link.style.color = '#F5C400'; link.style.textDecoration = 'underline';
            e.appendChild(link);
          } catch (e) { msg('Saque: ' + ((e && e.message) || e), false); }
          finally { $('sqSend').disabled = false; }
        });
      })();

// ===== Comprar / Vender (pool) =====
(function () {
        'use strict';
        var $ = function (id) { return document.getElementById(id); };
        var WA = window.WalletActions;
        function mk(msgId) { return function (txt, ok) { var e = $(msgId); if (!e) return null; e.textContent = txt; e.style.color = ok === false ? '#ff8a8a' : (ok ? '#7cf0a0' : ''); return e; }; }
        function short(a) { return a.slice(0, 4) + '…' + a.slice(-4); }
        function linkify(e, url) { if (!e) return; var a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'ver no Explorer'; a.style.color = '#F5C400'; a.style.textDecoration = 'underline'; e.appendChild(a); }
        async function ensure(btn) { if (!WA.address()) { await WA.connect(); if (btn) btn.textContent = '🟢 ' + short(WA.address()); } }
        function pick(name) { var r = document.querySelector('input[name="' + name + '"]:checked'); return r ? r.value : ''; }

        // --- Comprar com cripto ---
        var bcMsg = mk('bcMsg');
        // --- Lista de moedas/pools criados na plataforma (on-chain) + identidade (Supabase) ---
        var ENV = window.CMMD_ENV || {};
        var API_BASE = (ENV.API_URL || '').replace(/\/+$/, '');
        var SUPA_BASE = (ENV.SUPABASE_URL || '').replace(/\/+$/, '');
        function poolMetaUrl(mint) { return SUPA_BASE ? (SUPA_BASE + '/storage/v1/object/public/token-assets/md/' + mint + '.json') : ''; }
        async function loadPools() {
          var sel = $('bcPoolList'); if (!sel) return;
          try {
            var r = await fetch(API_BASE + '/api/factory/pools'); var j = await r.json();
            var pools = (j && j.pools) || [];
            var withId = await Promise.all(pools.map(async function (p) {
              var id = null; try { var ir = await fetch(poolMetaUrl(p.tokenMint) + '?cb=' + Date.now()); if (ir.ok) id = await ir.json(); } catch (_) {}
              return { p: p, id: id };
            }));
            sel.length = 1;
            withId.forEach(function (x) {
              var m = x.p.tokenMint;
              var nm = (x.id && (x.id.name || x.id.symbol)) ? ((x.id.name || '') + (x.id.symbol ? (' (' + x.id.symbol + ')') : '')) : ('Token');
              var opt = document.createElement('option'); opt.value = m;
              opt.textContent = nm + ' · ' + m.slice(0, 4) + '…' + m.slice(-4);
              sel.appendChild(opt);
            });
            if (withId.length === 0) sel.options[0].textContent = '— nenhum pool encontrado —';
          } catch (e) { sel.options[0].textContent = '— não foi possível carregar os pools —'; }
        }
        $('bcPoolList').addEventListener('change', function () { if (this.value) $('bcWant').value = this.value; });
        loadPools();
        $('bcConnect').addEventListener('click', async function () { try { var a = await WA.connect(); $('bcConnect').textContent = '🟢 ' + short(a); bcMsg('Carteira conectada.', true); } catch (e) { bcMsg((e && e.message) || e, false); } });
        async function trade(kind) {
          try {
            await ensure($('bcConnect'));
            var mint = $('bcWant').value.trim(); if (!mint) throw new Error('Cole o mint do token do pool.');
            $('bcBuy').disabled = true; $('bcSell').disabled = true;
            bcMsg((kind === 'buy' ? 'Comprando' : 'Vendendo') + '… confirme na carteira.', true);
            var r = kind === 'buy'
              ? await WA.buyToken({ tokenMint: mint, amount: $('bcAmount').value })
              : await WA.sellToken({ tokenMint: mint, amount: $('bcAmount').value });
            linkify(bcMsg((kind === 'buy' ? 'Compra' : 'Venda') + ' concluída on-chain (' + ((window.WalletActions && WalletActions.CLUSTER) || 'devnet') + '). ', true), r.explorer);
          } catch (e) { bcMsg((kind === 'buy' ? 'Compra' : 'Venda') + ': ' + ((e && e.message) || e), false); }
          finally { $('bcBuy').disabled = false; $('bcSell').disabled = false; }
        }
        $('bcBuy').addEventListener('click', function () { trade('buy'); });
        $('bcSell').addEventListener('click', function () { trade('sell'); });
      })();

// ===== Swap (motor de cotação + UI) =====
(function(){
    'use strict';
    // ---- Programa do pool fixo no código (proteção da seção 8 do prompt de swap) ----
    // MERGE verum_protocol: o cofre agora é o programa unificado (um único ID).
    var POOL_PROGRAM = (window.CMMD_ENV && (window.CMMD_ENV.VERUM_PROGRAM_ID || window.CMMD_ENV.POOL_PROGRAM)) || ((window.CMMD_ENV && window.CMMD_ENV.SOLANA_CLUSTER === 'mainnet') ? 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn' : '2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG');
    var NET = (window.CMMD_ENV && window.CMMD_ENV.SOLANA_CLUSTER === 'mainnet') ? 'mainnet' : 'devnet';

    // ---- Parâmetros de política (seções 3/4 do prompt de preço; seção 4 do swap) ----
    var FEE_TOKEN_BPS = 30;   // 0,30% por perna de token
    var FEE_STABLE_BPS = 10;  // 0,10% na perna USDC/USDT
    var TX_CAP_USD = 1000;    // teto por transação
    var DEPEG_BPS = 50;       // banda de 0,5% para paridade da stablecoin
    var QUOTE_TTL_S = 30;     // validade da cotação

    // ---- Dados de exemplo (SIMULAÇÃO; marcados claramente na UI) ----
    var STABLES = [
      { id:'USDC', name:'USD Coin',  kind:'stable', dec:6, mint:'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', px:1 },
      { id:'USDT', name:'Tether USD', kind:'stable', dec:6, mint:'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', px:1 },
    ];
    var TOKENS = [
      { id:'BDC',  name:'Bode Coin',       kind:'comunidade', dec:9, mint:'AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9', lastro:'USDC', S:50000000, V:12000000, R0:1000, R:9500, P:0.001, mintBurned:true, freezeBurned:true },
      { id:'VRC',  name:'Verum Coin',      kind:'cashback',   dec:9, mint:'42NcQ9VEaWe8WaKFdbDxqLXsJTqPj2gMArAk7c5ZkgxY', lastro:'USDC', S:100000000, V:0, R0:2000, R:52000, P:0.0005, mintBurned:true, freezeBurned:true },
      { id:'ESCT', name:'Escoteiros Coin', kind:'comunidade', dec:9, mint:'Ctauy54NbyabVqGXHuY5wwVEAh29mGhh5KGfif5jppZt', lastro:'USDT', S:25000000, V:20000000, R0:500, R:2500, P:0.001, mintBurned:true, freezeBurned:true },
    ];
    var ALL = {}; STABLES.concat(TOKENS).forEach(function(a){ ALL[a.id]=a; });

    // ===================== Motor de cotação (inteiro, BigInt, arredonda a favor do cofre) =====================
    // Todas as contas em unidades atômicas. Regra de preço (prompt de preço, política 2):
    //   • fase primária (V>0): compra e venda pelo preço fixo P → venda nunca paga acima da compra.
    //   • fase de lastro (V=0): preço = R/C para compra e venda.
    // R0 é piso permanente: na fase primária a venda paga P (não R/C), então o excedente fica no cofre.
    function pow10(n){ return 10n ** BigInt(n); }
    function toAtom(whole, dec){ // whole pode ser fracionário → inteiro atômico (trunca a favor do cofre)
      var s = String(whole); if(s.indexOf('e')>=0) s = Number(whole).toFixed(dec);
      var neg = s[0]==='-'; if(neg) s=s.slice(1);
      var p = s.split('.'); var frac = (p[1]||'').slice(0,dec); while(frac.length<dec) frac+='0';
      var v = BigInt(p[0]||'0')*pow10(dec) + BigInt(frac||'0'); return neg? -v : v;
    }
    function fromAtom(v, dec){ v=BigInt(v); var base=pow10(dec); var i=v/base, f=v%base;
      var fs=f.toString().padStart(dec,'0').replace(/0+$/,''); return fs? (i+'.'+fs) : i.toString(); }
    function feeOf(atom, bps){ return (BigInt(atom)*BigInt(bps))/10000n; } // trunca → favor da plataforma/cofre
    function poolAtoms(tk){
      var Sat=BigInt(tk.S)*pow10(tk.dec), Vat=BigInt(tk.V)*pow10(tk.dec), Cat=Sat-Vat;
      var sdec=ALL[tk.lastro].dec; var Rat=toAtom(tk.R, sdec); var Pq=toAtom(tk.P, sdec); // Pq = atômico de stable por 1 token inteiro
      return { Sat:Sat, Vat:Vat, Cat:Cat, Rat:Rat, Pq:Pq, sdec:sdec, primary: Vat>0n };
    }
    // stable -> token (compra). Retorna tokens atômicos ANTES da taxa, e quanto cabe.
    function buyTokens(tk, stableInAtom){
      var p=poolAtoms(tk);
      if(p.primary){
        var out = (BigInt(stableInAtom)*pow10(tk.dec))/p.Pq;         // floor
        var capped = out > p.Vat ? p.Vat : out;                      // não vende mais que o estoque
        return { out:capped, enough: out<=p.Vat, price:p.Pq, phase:'primária' };
      }
      // fase de lastro: sem estoque no cofre para compra (V=0) → sem liquidez de token
      return { out:0n, enough:false, price: p.Cat>0n? (p.Rat*pow10(tk.dec))/p.Cat : 0n, phase:'lastro', noInv:true };
    }
    // token -> stable (venda). Retorna stable atômico ANTES da taxa.
    function sellTokens(tk, tokenInAtom){
      var p=poolAtoms(tk);
      var out;
      if(p.primary){ out = (BigInt(tokenInAtom)*p.Pq)/pow10(tk.dec); }        // paga P fixo (floor)
      else { out = p.Cat>0n ? (BigInt(tokenInAtom)*p.Rat)/p.Cat : 0n; }       // paga R/C (floor)
      var solvent = out <= p.Rat;                                             // nunca paga mais que o lastro
      return { out: solvent? out : p.Rat, solvent:solvent, phase: p.primary?'primária':'lastro' };
    }
    // Cotação completa entre dois ativos. amountWhole no ativo `from`.
    function quote(fromId, toId, amountWhole){
      var f=ALL[fromId], t=ALL[toId];
      if(!f||!t||fromId===toId) return { err:'Selecione dois ativos diferentes.' };
      var amt = Number(String(amountWhole).replace(',','.'));
      if(!(amt>0)) return { empty:true };
      var route=[fromId], notes=[], feeAtomStable=0n, lastroLabel='—', price='—';
      var usdIn = f.kind==='stable' ? amt*f.px : amt * (ALL[f.lastro]? 1:1) * (f.P||0); // valor aproximado em USD
      // ----- caminhos -----
      var outAtom, outDec, outStableForFee;
      if(f.kind==='stable' && t.kind==='stable'){
        route.push(toId);
        var inAt=toAtom(amt,f.dec); var net=inAt - feeOf(inAt,FEE_STABLE_BPS);
        outAtom = net * pow10(t.dec) / pow10(f.dec); outDec=t.dec;
        feeAtomStable=feeOf(inAt,FEE_STABLE_BPS); price='1 '+fromId+' ≈ 1 '+toId; usdIn=amt*f.px;
      } else if(f.kind==='stable' && t.kind!=='stable'){
        // comprar token: a stable de pagamento precisa ser o lastro do token (senão converte stable→stable antes)
        var payStable=f.id, pre=amt, hop=null;
        if(f.id!==t.lastro){ hop=t.lastro; var a0=toAtom(amt,f.dec); var a1=a0-feeOf(a0,FEE_STABLE_BPS); pre=Number(fromAtom(a1*pow10(ALL[t.lastro].dec)/pow10(f.dec), ALL[t.lastro].dec)); feeAtomStable=feeOf(a0,FEE_STABLE_BPS); route.push(t.lastro); payStable=t.lastro; }
        route.push(toId);
        var b=buyTokens(t, toAtom(pre, ALL[payStable].dec));
        if(b.noInv) return { err:'Sem liquidez: todos os tokens já saíram do cofre (fase de lastro).' };
        var fee=feeOf(b.out, FEE_TOKEN_BPS); outAtom=b.out-fee; outDec=t.dec;
        price='1 '+toId+' = '+fromAtom(b.price, ALL[t.lastro].dec)+' '+t.lastro+' ('+b.phase+')';
        lastroLabel=fromAtom(poolAtoms(t).Rat, poolAtoms(t).sdec)+' '+t.lastro; usdIn=amt*f.px;
        if(!b.enough) notes.push('Compra limitada ao estoque do cofre.');
      } else if(f.kind!=='stable' && t.kind==='stable'){
        // vender token: recebe o lastro; se o destino for outra stable, converte depois
        var s=sellTokens(f, toAtom(amt,f.dec));
        if(!s.solvent) notes.push('Pagamento limitado ao lastro do cofre (solvência).');
        var feeT=feeOf(s.out, FEE_TOKEN_BPS); var gotStable=s.out-feeT; route.push(f.lastro);
        lastroLabel=fromAtom(poolAtoms(f).Rat, poolAtoms(f).sdec)+' '+f.lastro;
        price='1 '+fromId+' = '+fromAtom(poolAtoms(f).primary?poolAtoms(f).Pq:(poolAtoms(f).Cat>0n?poolAtoms(f).Rat*pow10(f.dec)/poolAtoms(f).Cat:0n), poolAtoms(f).sdec)+' '+f.lastro+' ('+s.phase+')';
        if(t.id!==f.lastro){ var g0=gotStable; var g1=g0-feeOf(g0,FEE_STABLE_BPS); feeAtomStable=feeOf(g0,FEE_STABLE_BPS); outAtom=g1*pow10(t.dec)/pow10(ALL[f.lastro].dec); route.push(toId); }
        else { outAtom=gotStable; }
        outDec=t.dec; usdIn=amt*(f.P||0);
      } else { // token -> token (rota atômica pelo lastro)
        var s2=sellTokens(f, toAtom(amt,f.dec));
        if(!s2.solvent) notes.push('Pagamento limitado ao lastro do cofre de origem.');
        var feeA=feeOf(s2.out, FEE_TOKEN_BPS); var midStable=s2.out-feeA; var midId=f.lastro; route.push(f.lastro);
        if(f.lastro!==t.lastro){ var m0=midStable; var m1=m0-feeOf(m0,FEE_STABLE_BPS); feeAtomStable+=feeOf(m0,FEE_STABLE_BPS); midStable=m1*pow10(ALL[t.lastro].dec)/pow10(ALL[f.lastro].dec); midId=t.lastro; route.push(t.lastro); }
        var b2=buyTokens(t, midStable);
        if(b2.noInv) return { err:'Sem liquidez no token de destino (fase de lastro).' };
        var feeB=feeOf(b2.out, FEE_TOKEN_BPS); outAtom=b2.out-feeB; outDec=t.dec; route.push(toId);
        lastroLabel=fromAtom(poolAtoms(t).Rat, poolAtoms(t).sdec)+' '+t.lastro;
        price='rota '+fromId+'→'+midId+'→'+toId; usdIn=amt*(f.P||0);
        if(!b2.enough) notes.push('Compra do destino limitada ao estoque do cofre.');
      }
      if(outAtom==null || outAtom<=0n) return { err:'Saída zero para este valor.' };
      return {
        out: fromAtom(outAtom, outDec), outAtom:outAtom, outDec:outDec, route:route, price:price,
        lastro:lastroLabel, usdIn:usdIn,
        feeLabel:(FEE_TOKEN_BPS/100)+'% token · '+(FEE_STABLE_BPS/100)+'% stable'+(feeAtomStable>0n?'':''),
        notes:notes
      };
    }

    // ===================== Autotestes do motor (seção 4 do prompt de preço) =====================
    (function selfTest(){
      try{
        var tk = TOKENS[0]; // BDC fase primária
        // I1/I2: comprar X stable → tokens, vender de volta nunca devolve mais que X (sem ciclo lucrativo)
        var X = toAtom(100, ALL[tk.lastro].dec);
        var bought = buyTokens(tk, X).out;
        var back = sellTokens(tk, bought).out;
        console.assert(back <= X, '[swap] I1 falhou: venda devolveu mais que a compra', {X:X.toString(), back:back.toString()});
        // I3 solvência: vender todo o circulante não excede o lastro
        var p=poolAtoms(tk); var all=sellTokens(tk, p.Cat);
        console.assert(all.out <= p.Rat, '[swap] I3 solvência falhou');
        // Fase de lastro (VRC, V=0): compra stable→token deve reportar sem inventário
        console.assert(buyTokens(TOKENS[1], toAtom(10,6)).noInv===true, '[swap] fase lastro deveria bloquear compra de token');
        console.log('[swap] autotestes do motor: OK');
      }catch(e){ console.warn('[swap] autoteste falhou', e); }
    })();

    // ===================== UI =====================
    var $=function(id){ return document.getElementById(id); };
    var state={ from:'USDC', to:'BDC', slip:0.5, picking:null, q:null, ttlTimer:null, ttlLeft:0, onchain:null };
    var POOLS=[]; // moedas dos pools criados na plataforma (kind:'pool'), carregadas on-chain
    function iconLabel(a){ return a.kind==='stable' ? '$' : (a.kind==='pool' ? (a.sym||a.id)[0] : a.id[0]); }
    function typeLabel(a){ return a.kind==='stable' ? 'stable' : (a.kind==='pool' ? 'pool' : a.kind); }
    function dispSym(a){ return a.kind==='pool' ? (a.sym||a.id) : a.id; }

    function setPick(side, id){
      var a=ALL[id]; if(!a) return;
      if(side==='from'){ $('swpSymFrom').textContent=dispSym(a); $('swpIconFrom').textContent=iconLabel(a); $('swpTypeFrom').textContent=' · '+typeLabel(a); }
      else { $('swpSymTo').textContent=dispSym(a); $('swpIconTo').textContent=iconLabel(a); $('swpTypeTo').textContent=' · '+typeLabel(a); }
    }
    function fmtUsd(v){ return v==null?'—':('US$ '+Number(v).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})); }

    // Mostra os detalhes da cotação (Rota, Preço, taxas, slippage…) só quando há valor cotado.
    function setInfo(show){ var el=$('swpInfo'); if(el) el.style.display = show ? '' : 'none'; }
    // Cotação/execução ON-CHAIN quando um dos lados é uma moeda de pool da plataforma.
    function recomputePool(fa, ta, amt){
      var cta=$('swpReview'); var st=$('swpState'); st.className='swp-state'; st.textContent='';
      var buying = !!(ta && ta.kind==='pool');
      var pool = buying ? ta : fa;
      var n=Number(String(amt||'').replace(',','.'));
      state.onchain={ action: buying?'buy':'sell', mint: pool.mint, amount: amt, toSym: (buying? dispSym(pool) : (ta?dispSym(ta):'quote')) };
      if(state.ttlTimer) clearInterval(state.ttlTimer);
      var price=(pool.price>0?pool.price:0);
      var est = (n>0 && price>0) ? (buying ? (n/price)*0.98 : (n*price)*0.98) : 0;
      $('swpRoute').innerHTML='<span class="hop">on-chain</span> <span style="opacity:.5">→</span> <span class="hop">pool</span>';
      $('swpPrice').textContent = price>0 ? ('~ '+price.toFixed(6)+' quote/token') : 'on-chain';
      $('swpFee').textContent='2% (cofre)'; $('swpLastro').textContent='on-chain'; $('swpTtl').textContent='on-chain';
      if(!amt || !(n>0)){ $('swpAmtTo').value=''; $('swpMin').textContent='—'; cta.disabled=true; cta.textContent='Informe um valor'; setInfo(false); return; }
      setInfo(true);
      $('swpAmtTo').value = est ? est.toFixed(6) : '—';
      $('swpMin').textContent = (est? est.toFixed(6):'—')+' (estimado)';
      cta.disabled=false; cta.textContent = buying ? 'Comprar (on-chain)' : 'Vender (on-chain)';
    }
    function recompute(){
      var amt=$('swpAmtFrom').value;
      var fa=ALL[state.from], ta=ALL[state.to];
      if((fa&&fa.kind==='pool')||(ta&&ta.kind==='pool')) return recomputePool(fa, ta, amt);
      state.onchain=null;
      var q=quote(state.from, state.to, amt);
      state.q=q;
      var cta=$('swpReview'); var st=$('swpState');
      st.className='swp-state'; st.textContent='';
      function showState(cls,msg){ st.className='swp-state on '+cls; st.textContent=msg; }
      if(q.empty||!amt){ $('swpAmtTo').value=''; $('swpRoute').textContent='—'; $('swpPrice').textContent='—'; $('swpFee').textContent='—'; $('swpLastro').textContent='—'; $('swpMin').textContent='—'; $('swpTtl').textContent='—'; cta.disabled=true; cta.textContent='Informe um valor'; setInfo(false); return; }
      if(q.err){ $('swpAmtTo').value=''; showState('err', q.err); cta.disabled=true; cta.textContent='Indisponível'; setInfo(false); return; }
      // limite por transação (seção 4 do swap)
      if(q.usdIn > TX_CAP_USD){ showState('warn','Limite por transação: US$ '+TX_CAP_USD+'. Reduza o valor.'); cta.disabled=true; cta.textContent='Limite excedido'; }
      else { cta.disabled=false; cta.textContent='Revisar swap'; }
      setInfo(true);
      $('swpAmtTo').value=q.out;
      $('swpRoute').innerHTML=q.route.map(function(r){ return '<span class="hop">'+r+'</span>'; }).join(' <span style="opacity:.5">→</span> ');
      $('swpPrice').textContent=q.price;
      $('swpFee').textContent=q.feeLabel;
      $('swpLastro').textContent=q.lastro;
      // mínimo a receber após slippage
      var minAtom=(q.outAtom*BigInt(Math.round((100-state.slip)*100)))/10000n;
      state.minOut=fromAtom(minAtom, q.outDec);
      $('swpMin').textContent=state.minOut+' '+state.to;
      if(q.notes&&q.notes.length) showState('warn', q.notes.join(' '));
      startTtl();
    }
    function startTtl(){
      if(state.ttlTimer) clearInterval(state.ttlTimer);
      state.ttlLeft=QUOTE_TTL_S; $('swpTtl').textContent=state.ttlLeft+'s';
      state.ttlTimer=setInterval(function(){
        state.ttlLeft--; $('swpTtl').textContent=(state.ttlLeft>0? state.ttlLeft+'s':'vencida');
        if(state.ttlLeft<=0){ clearInterval(state.ttlTimer); var st=$('swpState'); if(!st.classList.contains('err')){ st.className='swp-state on warn'; st.textContent='Cotação vencida — atualize o valor para recotar.'; } $('swpReview').disabled=true; $('swpReview').textContent='Cotação vencida'; }
      },1000);
    }

    // ---- modal seletor ----
    function openPicker(side){
      state.picking=side; $('swpSearch').value=''; renderList(''); $('swpModal').classList.add('on'); setTimeout(function(){ $('swpSearch').focus(); },30);
    }
    function closePicker(){ $('swpModal').classList.remove('on'); state.picking=null; }
    function sealHtml(a){ return a.kind==='token' ? '<span class="swp-seal">mint 🔥</span><span class="swp-seal">freeze 🔥</span>' : ''; }
    function lastroOf(a){ if(a.kind!=='token') return ''; return fromAtom(poolAtoms(a).Rat, poolAtoms(a).sdec)+' '+a.lastro; }
    function renderList(term){
      term=(term||'').toLowerCase();
      function match(a){ return !term || a.id.toLowerCase().indexOf(term)>=0 || (a.name||'').toLowerCase().indexOf(term)>=0 || (a.mint||'').toLowerCase().indexOf(term)>=0 || (a.sym&&a.sym.toLowerCase().indexOf(term)>=0); }
      function item(a){
        return '<button class="swp-item" data-pick="'+a.id+'">'
          +'<span class="tk">'+iconLabel(a)+'</span>'
          +'<span><span class="nm">'+a.name+' <span style="color:var(--muted);font-weight:700">'+a.id+'</span></span>'
          +'<span class="mt">'+(a.kind==='stable'?'Stablecoin':(a.kind+' · lastro '+a.lastro))+' '+sealHtml(a)+'</span></span>'
          +'<span class="rg">'+(a.kind==='token'?('<span class="swp-gold">'+lastroOf(a)+'</span><br>'):'')+a.mint.slice(0,4)+'…'+a.mint.slice(-4)+'</span>'
          +'</button>';
      }
      function poolItem(a){
        return '<button class="swp-item" data-pick="'+a.id+'">'
          +'<span class="tk">'+iconLabel(a)+'</span>'
          +'<span><span class="nm">'+a.name+' <span style="color:var(--muted);font-weight:700">'+(a.sym||'')+'</span></span>'
          +'<span class="mt">pool da plataforma · on-chain</span></span>'
          +'<span class="rg">'+a.mint.slice(0,4)+'…'+a.mint.slice(-4)+'</span>'
          +'</button>';
      }
      var sh=STABLES.filter(match).map(item).join('');
      var th=TOKENS.filter(match).map(item).join('');
      var ph=POOLS.filter(match).map(poolItem).join('');
      $('swpList').innerHTML=(sh?'<div class="swp-group">Stablecoins</div>'+sh:'')
        +(th?'<div class="swp-group">Tokens da Casa da Moeda</div>'+th:'')
        +(ph?'<div class="swp-group">Moedas da plataforma (pools)</div>'+ph:'')
        +((!sh&&!th&&!ph)?'<p class="swp-sub" style="margin:16px 4px">Nenhum ativo encontrado.</p>':'');
    }
    function choose(id){
      var side=state.picking;
      // impede from==to: se colidir, troca o outro lado
      if(side==='from'){ if(id===state.to) state.to=state.from; state.from=id; }
      else { if(id===state.from) state.from=state.to; state.to=id; }
      setPick('from', state.from); setPick('to', state.to); closePicker(); recompute();
    }

    // ---- revisão / confirmação (simulação) ----
    function openReview(){
      if(state.onchain){
        $('swpReviewBody').innerHTML=[
          ['Ação', state.onchain.action==='buy'?'Comprar (on-chain)':'Vender (on-chain)'],
          ['Você paga', ($('swpAmtFrom').value||'0')+' '+(state.onchain.action==='buy'?'(quote do pool)':dispSym(ALL[state.from]||{id:state.from}))],
          ['Você recebe (estimado)', ($('swpAmtTo').value||'—')],
          ['Taxa do cofre', '2% (1% Casa + 1% carteiras)'],
          ['Rede', NET + ' · você assina na carteira'],
        ].map(function(r){ return '<div><span class="k">'+r[0]+'</span><span class="v">'+r[1]+'</span></div>'; }).join('');
        $('swpReviewModal').classList.add('on');
        return;
      }
      if(!state.q || state.q.err || state.q.empty) return;
      $('swpReviewBody').innerHTML=[
        ['Você paga', ($('swpAmtFrom').value||'0')+' '+state.from],
        ['Você recebe (estimado)', state.q.out+' '+state.to],
        ['Mínimo a receber', (state.minOut||'—')+' '+state.to],
        ['Rota', state.q.route.join(' → ')],
        ['Preço', state.q.price],
        ['Taxa da plataforma', state.q.feeLabel],
        ['Lastro no cofre', state.q.lastro],
        ['Programa do pool', POOL_PROGRAM.slice(0,4)+'…'+POOL_PROGRAM.slice(-4)],
        ['Tolerância de slippage', state.slip.toString().replace('.',',')+'%'],
      ].map(function(r){ return '<div><span class="k">'+r[0]+'</span><span class="v'+(r[0]==='Lastro no cofre'?' swp-gold':'')+'">'+r[1]+'</span></div>'; }).join('');
      $('swpReviewModal').classList.add('on');
    }
    async function confirmSwap(){
      var st=$('swpState');
      var settle=(document.querySelector('input[name="swpSettle"]:checked')||{}).value||'SOL';
      var amt=$('swpAmtFrom').value;
      try{
        if(!window.WalletActions) throw new Error('Carteira indisponível.');
        // Moeda de pool: compra/venda REAL atômica contra o pool.
        if(state.onchain){
          st.className='swp-state on warn'; st.textContent=(state.onchain.action==='buy'?'Comprando':'Vendendo')+' — confirme na sua carteira…';
          if(!WalletActions.address()) await WalletActions.connect();
          var rr = state.onchain.action==='buy'
            ? await WalletActions.buyToken({ tokenMint: state.onchain.mint, amount: state.onchain.amount })
            : await WalletActions.sellToken({ tokenMint: state.onchain.mint, amount: state.onchain.amount });
          $('swpReviewModal').classList.remove('on');
          st.className='swp-state on ok';
          st.innerHTML=(state.onchain.action==='buy'?'Compra':'Venda')+' concluída on-chain ('+NET+'). <a href="'+rr.explorer+'" target="_blank" rel="noopener" style="color:#F5C400;text-decoration:underline">ver no Explorer</a>';
          return;
        }
        if(NET==='mainnet') throw new Error('esta troca ainda não está disponível na mainnet. Use as moedas de pool (compra/venda atômica).');
        st.className='swp-state on warn'; st.textContent='Conecte e assine na sua carteira…';
        if(!WalletActions.address()) await WalletActions.connect();
        var r=await WalletActions.payCasa({ asset: settle, amount: amt });
        $('swpReviewModal').classList.remove('on');
        st.className='swp-state on ok';
        st.innerHTML='Swap assinado ('+NET+'): perna de pagamento enviada em '+settle+'. A entrega de '+state.to+' é liquidação (demo). <a href="'+r.explorer+'" target="_blank" rel="noopener" style="color:#F5C400;text-decoration:underline">ver no Explorer</a>';
      }catch(e){ st.className='swp-state on err'; st.textContent='Swap: '+((e&&e.message)||e); }
    }

    // Carrega as moedas dos pools criados (on-chain) + identidade (Supabase) para o seletor.
    async function loadSwapPools(){
      try{
        var E=window.CMMD_ENV||{};
        var api=(E.API_URL||'').replace(/\/+$/,'');
        var supa=(E.SUPABASE_URL||'').replace(/\/+$/,'');
        var r=await fetch(api+'/api/factory/pools'); var j=await r.json(); var pools=(j&&j.pools)||[];
        var withId=await Promise.all(pools.map(async function(p){ var id=null; try{ var ir=await fetch(supa+'/storage/v1/object/public/token-assets/md/'+p.tokenMint+'.json?cb='+Date.now()); if(ir.ok) id=await ir.json(); }catch(_){} return {p:p,id:id}; }));
        POOLS=withId.map(function(x){
          var m=x.p.tokenMint;
          var sym=(x.id&&x.id.symbol)||m.slice(0,4);
          var nm=(x.id&&x.id.name)||'Token do pool';
          var price=Number(x.p.initialPrice)/1e9/Math.pow(10, Number(x.p.quoteDecimals||6));
          return { id:m, sym:sym, name:nm, mint:m, dec:Number(x.p.tokenDecimals), kind:'pool', quoteMint:x.p.quoteMint, quoteDec:Number(x.p.quoteDecimals), price:price };
        });
        POOLS.forEach(function(a){ ALL[a.id]=a; });
        if(state.picking) renderList(($('swpSearch')||{}).value||'');
      }catch(e){ /* best-effort — pools não bloqueiam o swap */ }
    }

    // ---- wiring ----
    function init(){
      if(!$('swap')) return;
      setPick('from', state.from); setPick('to', state.to);
      $('swpAmtFrom').addEventListener('input', recompute);
      $('swpPickFrom').addEventListener('click', function(){ openPicker('from'); });
      $('swpPickTo').addEventListener('click', function(){ openPicker('to'); });
      $('swpFlip').addEventListener('click', function(){ var a=state.from; state.from=state.to; state.to=a; setPick('from',state.from); setPick('to',state.to); recompute(); });
      $('swpSearch').addEventListener('input', function(e){ renderList(e.target.value); });
      $('swpList').addEventListener('click', function(e){ var b=e.target.closest('[data-pick]'); if(b) choose(b.getAttribute('data-pick')); });
      $('swpModal').addEventListener('click', function(e){ if(e.target===$('swpModal')) closePicker(); });
      document.querySelectorAll('.swp-slip button').forEach(function(b){ b.addEventListener('click', function(){ document.querySelectorAll('.swp-slip button').forEach(function(x){ x.classList.remove('on'); }); b.classList.add('on'); state.slip=parseFloat(b.getAttribute('data-slip')); recompute(); }); });
      $('swpReview').addEventListener('click', openReview);
      $('swpConfirm').addEventListener('click', confirmSwap);
      $('swpCancel').addEventListener('click', function(){ $('swpReviewModal').classList.remove('on'); });
      $('swpReviewModal').addEventListener('click', function(e){ if(e.target===$('swpReviewModal')) $('swpReviewModal').classList.remove('on'); });
      recompute();
      loadSwapPools();
    }

    // API pública: selecionar uma moeda a partir do painel de ativos → abre o swap comprando-a.
    window.CMMDSwap = {
      selectTo: function(id){
        if(!ALL[id]) return;
        var a=ALL[id];
        if(a.kind==='token'){
          // comprar o token: "você recebe" = token; "você paga" = a stablecoin de lastro
          state.to=id;
          state.from=(ALL[a.lastro] ? a.lastro : 'USDC');
        } else {
          // clicou numa stablecoin: coloca como "você paga", mantém um token no destino
          state.from=id;
          if(state.to===id || ALL[state.to].kind!=='token'){ state.to=(TOKENS[0]?TOKENS[0].id:state.to); }
        }
        setPick('from', state.from); setPick('to', state.to);
        var amt=$('swpAmtFrom'); if(amt && !amt.value) amt.value='';
        recompute();
        var el=$('swap'); if(el){ el.scrollIntoView({ behavior:'smooth', block:'start' }); }
        if(amt) setTimeout(function(){ try{ amt.focus({preventScroll:true}); }catch(_){ amt.focus(); } }, 350);
      }
    };

    if(document.readyState==='loading') document.addEventListener('DOMContentLoaded', init); else init();
  })();
