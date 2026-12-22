/* Kiryat — núcleo puro da página /wallet (espelho de partes de src/wallet; equivalência verificada por teste).
   Sem DOM e sem rede. Depende de pf-math.js (detector de segredos). */
(function (root) {
  'use strict';
  var PF = root.KiryatPF;
  var EVM_CHAINS = { 1: 'ethereum', 56: 'bnb-chain', 137: 'polygon', 42161: 'arbitrum-one', 8453: 'base', 10: 'optimism', 43114: 'avalanche-c' };
  var NO_FUNDS = 'Esta assinatura é apenas uma prova de controle da conta. Ela NÃO autoriza transferências, aprovações de tokens nem qualquer movimentação de fundos.';
  var MAX = 2000;
  function networkByChainId(raw) {
    if (raw === null || raw === undefined) return null;
    var s = String(raw).trim();
    var n = /^0x[0-9a-f]+$/i.test(s) ? parseInt(s, 16) : /^\d+$/.test(s) ? Number(s) : NaN;
    return Number.isSafeInteger(n) && EVM_CHAINS[n] ? EVM_CHAINS[n] : null;
  }
  function chainIdOf(networkId) {
    for (var k in EVM_CHAINS) if (EVM_CHAINS[k] === networkId) return '0x' + Number(k).toString(16);
    return null;
  }
  function buildLoginMessage(i) {
    if (!/^[a-z0-9.-]+(:\d+)?$/i.test(i.domain)) throw fail('invalid-request', 'domínio inválido para a mensagem de login');
    var lines = [i.domain + ' quer confirmar que você controla esta conta.', '', 'Endereço: ' + i.address, 'Rede: ' + i.networkLabel, 'Nonce: ' + i.nonce, 'Emitida em: ' + i.issuedAt];
    if (i.expiresAt) lines.push('Expira em: ' + i.expiresAt);
    lines.push('', i.statement || NO_FUNDS);
    return lines.join('\n');
  }
  function fail(kind, message, code) { var e = new Error(message); e.kind = kind; e.code = code === undefined ? null : code; return e; }
  function assertSafeMessage(text) {
    if (typeof text !== 'string' || !text.trim()) throw fail('invalid-request', 'A mensagem está vazia.');
    if (text.length > MAX) throw fail('invalid-request', 'A mensagem passa de ' + MAX + ' caracteres.');
    if (PF.looksLikeSecret(text) || text.split('\n').some(function (l) { return PF.looksLikeSecret(l); })) throw fail('unsafe', 'O texto parece conter uma seed phrase ou chave privada. Nada foi enviado à carteira.');
    if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw fail('unsafe', 'A mensagem contém caracteres de controle.');
    if (/^(0x)?[0-9a-f]{64,}$/i.test(text.trim())) throw fail('unsafe', 'Assinatura cega bloqueada: um bloco hexadecimal pode ser um hash ou transação disfarçado.');
    return text;
  }
  var MSG = {
    rejected: 'Você recusou o pedido na carteira. Nada foi assinado nem enviado.',
    'pending-request': 'Já existe um pedido aberto na carteira. Responda a ele (ou feche-o) e tente de novo.',
    unsupported: 'A carteira ou a rede não suporta esta operação.',
    unavailable: 'Carteira não encontrada. Instale/abra a carteira e recarregue a página.',
    disconnected: 'A carteira está desconectada. Conecte de novo para continuar.',
    'unknown-network': 'A carteira não conhece esta rede. Adicione-a na própria carteira e tente de novo.',
    'invalid-request': 'Pedido inválido.',
    unsafe: 'Pedido bloqueado por segurança.',
    failed: 'A carteira devolveu um erro.'
  };
  var REJECT = /user (rejected|denied|cancel|declin|refus)|rejected the request|request rejected|cancell?ed by (the )?user|denied (by|transaction)|user closed|action_cancelled|approval denied|user abort/i;
  function normalizeError(e) {
    if (e && e.kind && MSG[e.kind]) return { kind: e.kind, message: e.kind === 'unsafe' || e.kind === 'invalid-request' ? e.message : MSG[e.kind], code: e.code === undefined ? null : e.code };
    var o = e && typeof e === 'object' ? e : {};
    var code = typeof o.code === 'number' || typeof o.code === 'string' ? o.code : null;
    var text = typeof o.message === 'string' ? o.message : typeof e === 'string' ? e : '';
    var c = code === null ? '' : String(code);
    var kind = 'failed';
    if (c === '4001' || c === 'ACTION_REJECTED' || REJECT.test(text) || c === '4100') kind = 'rejected';
    else if (c === '-32002') kind = 'pending-request';
    else if (c === '4200' || c === '-32601') kind = 'unsupported';
    else if (c === '4900' || c === '4901') kind = 'disconnected';
    else if (c === '4902') kind = 'unknown-network';
    else if (c === '-32602') kind = 'invalid-request';
    return { kind: kind, message: MSG[kind], code: code };
  }
  var KEY_EXPORT = /export(Key|Seed|Phrase|Secret|Wallet)|get(Seed|Mnemonic|Secret|PrivateKey)|reveal(Seed|Key)|(private|secret)Key|mnemonic|seedPhrase/i;
  function exportsKeys(provider) {
    var names = {};
    for (var o = provider; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) Object.getOwnPropertyNames(o).forEach(function (k) { names[k] = 1; });
    return Object.keys(names).some(function (k) { return KEY_EXPORT.test(k); });
  }
  root.KiryatWallet = { EVM_CHAINS: EVM_CHAINS, networkByChainId: networkByChainId, chainIdOf: chainIdOf, buildLoginMessage: buildLoginMessage, assertSafeMessage: assertSafeMessage, normalizeError: normalizeError, exportsKeys: exportsKeys, NO_FUNDS: NO_FUNDS };
})(typeof window !== 'undefined' ? window : globalThis);
