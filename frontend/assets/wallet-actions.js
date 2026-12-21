/* =========================================================
   Wallet Actions — ações NÃO-CUSTODIAIS assinadas (rede = a do backend)
   pela carteira do usuário (Verum / Phantom / Solflare).
   A plataforma/backend NUNCA movem fundos: o usuário assina
   cada transação na própria carteira.

   Reusa o fluxo de assinatura à prova de Verum (a Verum devolve
   a tx inteira serializada e descarta o co-signer — por isso
   re-aplicamos partialSign dos signers extras).
   Expõe window.WalletActions.
   ========================================================= */
(function () {
  'use strict';
  var E = window.CMMD_ENV || {};
  var WEB3_URL = E.WEB3_URL || 'https://esm.sh/@solana/web3.js@1.98.0';
  var SPL_URL = E.SPL_URL || 'https://esm.sh/@solana/spl-token@0.4.9?deps=@solana/web3.js@1.98.0';
  // Rede on-chain: vem do env.js (gerado a partir do FACTORY_CLUSTER do backend). O backend monta
  // as transações para UMA rede; o site precisa enviar para a mesma, senão a tx é rejeitada.
  var CLUSTER = E.SOLANA_CLUSTER === 'mainnet' ? 'mainnet' : 'devnet';
  var MAINNET = CLUSTER === 'mainnet';
  // RPC do navegador: Helius (sem os rate limits da pública). Sobrescreva com SOLANA_PUBLIC_RPC_URL.
  var HELIUS_KEY = '8a08d39d-8d3d-4bb8-8741-54e0c54face0';
  var RPC = E.SOLANA_PUBLIC_RPC_URL
    || (MAINNET ? 'https://mainnet.helius-rpc.com/?api-key=' + HELIUS_KEY
                : (E.RPC_DEVNET || 'https://devnet.helius-rpc.com/?api-key=' + HELIUS_KEY));

  var w3 = null, spl = null, WALLET = null;

  async function loadW3() { if (!w3) w3 = await import(/* @vite-ignore */ WEB3_URL); return w3; }
  async function loadSpl() { if (!spl) spl = await import(/* @vite-ignore */ SPL_URL); return spl; }

  function getProvider() {
    return window.verum
      || window.verumWallet
      || (window.solana && window.solana.isVerum ? window.solana : null)
      || (window.phantom && window.phantom.solana)
      || (window.solana && window.solana.isPhantom ? window.solana : null)
      || window.solana || null;
  }
  function rpc() { return new w3.Connection(RPC, 'confirmed'); }
  function address() { return WALLET; }
  function expl(sig) { return 'https://explorer.solana.com/tx/' + sig + (MAINNET ? '' : '?cluster=devnet'); }
  var B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

  async function connect() {
    var p = getProvider();
    if (!p || typeof p.connect !== 'function') throw new Error('Nenhuma carteira Solana encontrada. Instale a Verum, Phantom ou Solflare.');
    await loadW3();
    var res = await p.connect();
    var pk = (res && res.publicKey) || p.publicKey;
    var addr = pk ? pk.toString() : '';
    if (!B58.test(addr)) throw new Error('Não foi possível ler o endereço da carteira.');
    WALLET = addr;
    return addr;
  }

  /* ---------- assinatura tolerante (à prova de Verum) ---------- */
  function _b58decode(str) {
    var A = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
    var bytes = [0];
    for (var k = 0; k < str.length; k++) {
      var val = A.indexOf(str[k]); if (val < 0) return null;
      var carry = val;
      for (var j = 0; j < bytes.length; j++) { carry += bytes[j] * 58; bytes[j] = carry & 0xff; carry = carry >> 8; }
      while (carry) { bytes.push(carry & 0xff); carry = carry >> 8; }
    }
    for (var z = 0; z < str.length && str[z] === '1'; z++) bytes.push(0);
    return Uint8Array.from(bytes.reverse());
  }
  function _toU8(x) {
    if (!x && x !== 0) return null;
    if (x instanceof Uint8Array) return x;
    if (Array.isArray(x)) { try { return Uint8Array.from(x); } catch (_) { return null; } }
    if (x.type === 'Buffer' && Array.isArray(x.data)) return Uint8Array.from(x.data);
    if (x.buffer && typeof x.byteLength === 'number') return new Uint8Array(x.buffer, x.byteOffset || 0, x.byteLength);
    if (typeof x === 'string') {
      var b58 = _b58decode(x); if (b58) return b58;
      try { var b = atob(x); var u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i); return u; } catch (_) { return null; }
    }
    return null;
  }
  function _rawFromSigned(signed, tx, extraSigners) {
    var reSign = function (t) { try { if (extraSigners && extraSigners.length) t.partialSign.apply(t, extraSigners); } catch (_) {} return t; };
    var ser = function (t) { try { return t.serialize({ requireAllSignatures: false, verifySignatures: false }); } catch (_) { return null; } };
    if (signed && typeof signed.serialize === 'function') { var r0 = ser(reSign(signed)); if (r0) return r0; }
    var asBytes = _toU8(signed) || _toU8(signed && signed.data) || _toU8(signed && signed.signedTransaction)
      || _toU8(signed && signed.transaction) || _toU8(signed && signed.serializedTransaction) || _toU8(signed && signed.signedTx);
    if (asBytes) { try { var parsed = w3.Transaction.from(asBytes); var r1 = ser(reSign(parsed)); if (r1) return r1; } catch (_) {} return asBytes; }
    var sigs = null;
    if (signed && Array.isArray(signed.signatures)) sigs = signed.signatures;
    else if (signed && signed.signature != null) sigs = [{ publicKey: tx.feePayer, signature: signed.signature }];
    if (sigs) {
      try {
        sigs.forEach(function (s) {
          var sg = _toU8(s.signature != null ? s.signature : s); if (!sg) return;
          var p = s.publicKey != null ? s.publicKey : tx.feePayer;
          if (p && !p.toBytes) { try { p = new w3.PublicKey(p.toString ? p.toString() : p); } catch (_) { p = tx.feePayer; } }
          tx.addSignature(p, sg.length >= 64 ? sg.slice(0, 64) : sg);
        });
        return ser(tx);
      } catch (_) {}
    }
    return null;
  }
  // Repete em erro de rate limit (429) da RPC com backoff exponencial.
  async function _retry429(fn, tries) {
    tries = tries || 5; var delay = 500;
    for (var i = 0; i < tries; i++) {
      try { return await fn(); }
      catch (e) {
        var m = (e && e.message) || '';
        if (i === tries - 1 || !/429|rate limit|Too Many Requests/i.test(m)) throw e;
        await new Promise(function (r) { setTimeout(r, delay); }); delay *= 2;
      }
    }
  }

  async function sendTx(c, provider, feePayer, ixs, extraSigners, blockhash) {
    var tx = new w3.Transaction();
    // Só adiciona ComputeBudget se as instruções (ex.: vindas do backend) ainda não tiverem uma,
    // senão a Solana rejeita a tx por "duplicate instruction".
    var CB = 'ComputeBudget111111111111111111111111111111';
    var hasCU = ixs.some(function (ix) { try { return ix.programId.toBase58() === CB; } catch (_) { return false; } });
    if (!hasCU) tx.add(w3.ComputeBudgetProgram.setComputeUnitLimit({ units: 400000 }));
    ixs.forEach(function (ix) { tx.add(ix); });
    tx.feePayer = feePayer;
    // Reaproveita o blockhash que o backend já pôs na tx (evita um getLatestBlockhash que
    // frequentemente dá 429 na RPC pública); só busca um novo se não vier.
    tx.recentBlockhash = blockhash || (await _retry429(function () { return c.getLatestBlockhash('confirmed'); })).blockhash;
    if (extraSigners && extraSigners.length) tx.partialSign.apply(tx, extraSigners);
    var isCancel = function (e) { return /reject|denied|cancel|declin|user rejected/i.test((e && e.message) || ''); };
    var signed = await provider.signTransaction(tx);
    var raw = _rawFromSigned(signed, tx, extraSigners);
    if (raw) {
      var sig = await _retry429(function () { return c.sendRawTransaction(raw, { skipPreflight: false }); });
      await _retry429(function () { return c.confirmTransaction(sig, 'confirmed'); });
      return sig;
    }
    if (typeof provider.signAndSendTransaction === 'function') {
      try {
        var res = await provider.signAndSendTransaction(tx);
        var s = (res && (res.signature || res.sig)) || (typeof res === 'string' ? res : null);
        if (s) { await c.confirmTransaction(s, 'confirmed'); return s; }
      } catch (e) { if (isCancel(e)) throw e; }
    }
    throw new Error('A carteira retornou a assinatura em formato não suportado.');
  }

  /* ---------- SAQUE: transferência não-custodial ---------- */
  async function transferSol(opts) {
    await loadW3(); var c = rpc(); var p = getProvider();
    if (!WALLET) throw new Error('Conecte a carteira primeiro.');
    if (!B58.test(String(opts.to || ''))) throw new Error('Endereço de destino inválido (base58).');
    var lamports = Math.round(Number(opts.amount) * w3.LAMPORTS_PER_SOL);
    if (!(lamports > 0)) throw new Error('Informe um valor maior que zero.');
    var from = new w3.PublicKey(WALLET);
    var bal = await c.getBalance(from);
    if (lamports + 5000 > bal) throw new Error('Saldo de SOL insuficiente (precisa cobrir o valor + taxa de rede).');
    var ix = w3.SystemProgram.transfer({ fromPubkey: from, toPubkey: new w3.PublicKey(opts.to), lamports: lamports });
    var sig = await sendTx(c, p, from, [ix], []);
    return { sig: sig, explorer: expl(sig) };
  }

  async function transferToken(opts) {
    await loadW3(); await loadSpl(); var c = rpc(); var p = getProvider();
    if (!WALLET) throw new Error('Conecte a carteira primeiro.');
    if (!B58.test(String(opts.mint || ''))) throw new Error('Endereço do token (mint) inválido.');
    if (!B58.test(String(opts.to || ''))) throw new Error('Endereço de destino inválido (base58).');
    var owner = new w3.PublicKey(WALLET), dest = new w3.PublicKey(opts.to), mintPk = new w3.PublicKey(opts.mint);
    var info = await c.getAccountInfo(mintPk);
    if (!info) throw new Error('Token (mint) não encontrado na ' + CLUSTER + '.');
    var tokenProgram = info.owner; // SPL clássico ou Token-2022 (detectado pelo dono do mint)
    var mintData = await spl.getMint(c, mintPk, 'confirmed', tokenProgram);
    var decimals = mintData.decimals;
    var amount = BigInt(Math.round(Number(opts.amount) * Math.pow(10, decimals)));
    if (!(amount > 0n)) throw new Error('Informe um valor maior que zero.');
    var fromAta = spl.getAssociatedTokenAddressSync(mintPk, owner, false, tokenProgram);
    var toAta = spl.getAssociatedTokenAddressSync(mintPk, dest, false, tokenProgram);
    var fromAcc = await c.getTokenAccountBalance(fromAta).catch(function () { return null; });
    if (!fromAcc) throw new Error('Você não tem esse token na carteira conectada (sem conta de token).');
    if (BigInt(fromAcc.value.amount) < amount) throw new Error('Saldo do token insuficiente.');
    var ixs = [];
    var toInfo = await c.getAccountInfo(toAta);
    if (!toInfo) ixs.push(spl.createAssociatedTokenAccountInstruction(owner, toAta, dest, mintPk, tokenProgram)); // paga a ATA do destino
    ixs.push(spl.createTransferCheckedInstruction(fromAta, mintPk, toAta, owner, amount, decimals, [], tokenProgram));
    var sig = await sendTx(c, p, owner, ixs, []);
    return { sig: sig, explorer: expl(sig), decimals: decimals };
  }

  /* ---------- COMPRA/SWAP: perna de pagamento (real, não-custodial) ----------
     DEMO devnet: sem AMM on-chain, o swap/compra atômico não é possível de forma
     não-custodial. Aqui o usuário ASSINA o pagamento real (SOL/USDC) à tesouraria
     da Casa; a entrega/liquidação do ativo é etapa de demonstração à parte. */
  var CASA = E.CASA_TREASURY || 'AJzzH4oHWPbsMSCaCWD7Yy4ha64sYRwstWjdj1QfPrXv';
  var USDC = E.QUOTE_MINT || (MAINNET ? 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v' : (E.USDC_DEVNET || '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'));

  function mintOf(asset) { return asset === 'USDC' ? USDC : asset; }

  // Paga `amount` do `asset` ('SOL' | 'USDC' | <mint base58>) para a tesouraria da Casa.
  async function payCasa(opts) {
    // Na mainnet NÃO há entrega automática do ativo de destino: cobrar aqui seria receber dinheiro
    // real sem contrapartida. Só as moedas de pool (compra/venda atômica) operam na mainnet.
    if (MAINNET) throw new Error('Esta troca ainda não está disponível na mainnet. Use as moedas de pool (compra/venda atômica).');
    var dest = opts.to || CASA;
    if (opts.asset === 'SOL') return transferSol({ amount: opts.amount, to: dest });
    return transferToken({ mint: mintOf(opts.asset), amount: opts.amount, to: dest });
  }

  /* ---------- COMPRA/VENDA ATÔMICA via o pool (opção 1) ----------
     NÃO-CUSTODIAL: o backend MONTA a transação (Anchor, com o usuário como buyer/seller)
     e devolve NÃO-ASSINADA; o usuário assina aqui na carteira e envia. O backend nunca
     assina nem guarda fundos. */
  var API = (E.API_URL || '').replace(/\/+$/, ''); // '' = mesma origem (Vercel)
  async function apiGet(path) {
    var r = await fetch(API + path); var t = await r.text(); var j; try { j = JSON.parse(t); } catch (_) { j = {}; }
    if (!r.ok) throw new Error((j && j.error && j.error.message) || ('HTTP ' + r.status)); return j;
  }
  async function apiPost(path, body) {
    var r = await fetch(API + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    var t = await r.text(); var j; try { j = JSON.parse(t); } catch (_) { j = {}; }
    if (!r.ok) throw new Error((j && j.error && j.error.message) || ('HTTP ' + r.status)); return j;
  }
  function b64ToBytes(b64) { var s = atob(b64); var u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; }

  // Pede a tx montada ao backend, reconstrói, e ASSINA/ENVIA pela carteira (fluxo à prova de Verum).
  async function signBackendTx(path, body) {
    await loadW3(); var c = rpc(); var p = getProvider();
    if (!WALLET) throw new Error('Conecte a carteira primeiro.');
    var out = await apiPost(path, body);
    if (!out || !out.txBase64) throw new Error('Backend não retornou a transação.');
    var built = w3.Transaction.from(b64ToBytes(out.txBase64));
    var sig = await sendTx(c, p, new w3.PublicKey(WALLET), built.instructions, [], built.recentBlockhash);
    return { sig: sig, explorer: expl(sig) };
  }

  // Compra `tokenMint` pagando `amount` do quote do pool (ex.: USDC devnet). Atômico, não-custodial.
  // Envia o valor em UI; o backend converte com as casas do pool (sem GET /pool lento no cliente).
  async function buyToken(opts) {
    if (!WALLET) await connect();
    if (!(Number(opts.amount) > 0)) throw new Error('Informe um valor maior que zero.');
    return signBackendTx('/api/factory/buy-tx', { tokenMint: opts.tokenMint, buyer: WALLET, quoteUi: String(opts.amount), minTokensOut: '0' });
  }

  // Vende `amount` tokens de `tokenMint` recebendo o quote do pool. Atômico, não-custodial.
  async function sellToken(opts) {
    if (!WALLET) await connect();
    if (!(Number(opts.amount) > 0)) throw new Error('Informe um valor maior que zero.');
    return signBackendTx('/api/factory/sell-tx', { tokenMint: opts.tokenMint, seller: WALLET, tokensUi: String(opts.amount), minQuoteOut: '0' });
  }

  // Cria o pool NÃO-CUSTODIAL: gera o mint no cliente, o backend monta a tx com o
  // usuário como authority/payer, e o usuário ASSINA (o mint co-assina no cliente).
  async function createPool(params) {
    if (!WALLET) await connect();
    await loadW3(); var c = rpc(); var p = getProvider();
    var mintKp = w3.Keypair.generate();
    var body = Object.assign({}, params || {}, { mint: mintKp.publicKey.toBase58(), authority: WALLET });
    var out = await apiPost('/api/factory/pool-tx', body);
    if (!out || !out.txBase64) throw new Error('Backend não retornou a transação do pool.');
    var built = w3.Transaction.from(b64ToBytes(out.txBase64));
    var sig = await sendTx(c, p, new w3.PublicKey(WALLET), built.instructions, [mintKp], built.recentBlockhash);
    return { sig: sig, tokenMint: out.tokenMint, pool: out.pool, explorer: expl(sig) };
  }

  // Preenche os rótulos de rede do HTML: [data-net] recebe o nome da rede; [data-net-dev-only]
  // some na mainnet (avisos de "rede de teste").
  function paintNet() {
    Array.prototype.forEach.call(document.querySelectorAll('[data-net]'), function (el) {
      el.textContent = el.getAttribute('data-net') === 'cap' ? (MAINNET ? 'Mainnet' : 'Devnet') : CLUSTER;
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-net-dev-only]'), function (el) { el.hidden = MAINNET; });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', paintNet); else paintNet();

  window.WalletActions = {
    connect: connect,
    address: address,
    getProvider: getProvider,
    loadW3: loadW3,
    rpc: rpc,
    transferSol: transferSol,
    transferToken: transferToken,
    payCasa: payCasa,
    buyToken: buyToken,
    sellToken: sellToken,
    createPool: createPool,
    explorer: expl,
    CLUSTER: CLUSTER,
    MAINNET: MAINNET,
    RPC_URL: RPC,
    CASA: CASA,
    USDC: USDC,
  };
})();
