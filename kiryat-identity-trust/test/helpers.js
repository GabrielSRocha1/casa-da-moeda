import crypto from 'node:crypto';
import { createKiryat } from '../src/index.js';
import { Store } from '../src/core/store.js';
import { Ed25519Signer, generateEd25519KeyPair, base58Encode } from '../src/core/crypto.js';
import { MemoryStorage } from '../src/storage.js';

export function newSolWallet() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  return { address: base58Encode(raw), sign: (msg) => crypto.sign(null, Buffer.from(msg), privateKey).toString('base64') };
}

export const T0 = Date.parse('2026-12-15T12:00:00Z');

export function makeClock(start = T0) {
  const c = { now: start, fn: () => c.now, advance(ms) { c.now += ms; } };
  return c;
}

/** Leitor on-chain falso, configurável por teste. Nunca inventa: lança se não configurado. */
export function fakeReader(state) {
  return {
    family: 'solana',
    state,
    async readToken({ address }) {
      const s = state.tokens?.[address];
      if (!s) throw Object.assign(new Error('mint não encontrado'), { code: 'MINT_NOT_FOUND', status: 404 });
      return s;
    },
    async readBalance({ holder, token }) {
      const b = state.balances?.[`${holder}|${token}`];
      if (!b) throw Object.assign(new Error('sem saldo configurado'), { code: 'NO_BALANCE' });
      return b;
    },
  };
}

export function setup({ withSigner = true, storages = null, readerState = { tokens: {}, balances: {} }, priceSources = [], priceConfig = {}, integrations = {} } = {}) {
  const clock = makeClock();
  const keys = generateEd25519KeyPair();
  const signer = withSigner ? new Ed25519Signer(keys) : null;
  const reader = fakeReader(readerState);
  const st = storages ?? [new MemoryStorage('a', 'https://a.cdn.invalid'), new MemoryStorage('b', 'https://b.cdn.invalid')];
  const k = createKiryat({
    store: new Store(), clock: clock.fn, signer, storages: st,
    chainReaders: { solana: reader, evm: { family: 'evm', async readToken() { throw new Error('evm não configurado'); } } },
    priceSources, priceConfig, integrations,
    domainVerifier: async () => ({ ok: true, method: 'dns_txt', evidence: ['TXT fake'] }),
    dataKey: crypto.randomBytes(32).toString('hex'),
  });
  return { k, clock, signer, keys, reader, readerState, storages: st };
}

export const ACTOR = 'tester';

/** Emissor tecnicamente verificado (domínio + carteira Solana por assinatura). */
export async function makeVerifiedIssuer(k, { name = 'Empresa Teste', domain = 'empresa-teste.com.br', networks = ['solana'] } = {}) {
  const wallet = newSolWallet();
  const i = k.issuers.create({ name, authorizedNetworks: networks, officialDomains: [domain], wallets: [{ network: 'solana', address: wallet.address, label: 'Institucional' }] }, ACTOR);
  await k.issuers.verifyDomain(i.id, domain, ACTOR);
  const ch = k.issuers.createWalletChallenge(i.id, { network: 'solana', address: wallet.address });
  k.issuers.verifyWalletSignature(i.id, { network: 'solana', address: wallet.address, signature: wallet.sign(ch.message) }, ACTOR);
  return { issuer: k.issuers.get(i.id), wallet };
}

export function tokenInput(issuerId, mint, over = {}) {
  return {
    issuerId, network: 'solana', address: mint, name: 'Kiryat Dollar', symbol: 'KUSD', decimals: 6, totalSupplyRaw: '1000000000000',
    website: 'https://empresa-teste.com.br', description: 'Token de teste',
    documentation: [{ title: 'Termos', uri: 'https://empresa-teste.com.br/termos.pdf', sha256: 'a'.repeat(64) }],
    pricing: { nominal: { value: '1', currency: 'USD' }, redemption: { value: '1', currency: 'USD', conditions: 'Resgate contra USD conforme contrato', contractRef: 'CT-001' } },
    ...over,
  };
}

/** Token registrado, contrato verificado on-chain (leitor falso) e promovido a verified. */
export async function makeVerifiedToken(ctx, { symbol = 'KUSD', name = 'Kiryat Dollar', supply = '1000000000000', issuerOpts } = {}) {
  const { k, readerState } = ctx;
  const { issuer, wallet } = await makeVerifiedIssuer(k, issuerOpts);
  const mint = newSolWallet().address;
  readerState.tokens[mint] = {
    standard: 'SPL Token', decimals: 6, name, symbol, totalSupplyRaw: supply,
    // a autoridade de atualização lida da rede É a carteira do emissor verificada por assinatura → controle provado
    authorities: { mintAuthority: null, freezeAuthority: null, updateAuthority: wallet.address }, metadata: null, observedAt: { slot: 123 },
  };
  const t = k.tokens.register(tokenInput(issuer.id, mint, { symbol, name, totalSupplyRaw: supply, issuerAddress: wallet.address }), ACTOR);
  await k.tokens.verifyContract(t.key, ACTOR);
  const p = k.tokens.promote(t.key, ACTOR);
  if (!p.promoted) throw new Error('promoção falhou: ' + p.blockers.join(','));
  return { key: t.key, mint, issuer, wallet };
}

/** Cadastra um endereço de reserva e prova a posse por assinatura de desafio (única forma aceita para reserva on-chain confirmada). */
export function addSignedReserve(k, key, wallet = newSolWallet(), role = 'reserve') {
  k.tokens.addAddress(key, role, { network: 'solana', address: wallet.address }, ACTOR);
  const ch = k.tokens.createAddressChallenge(key, role, { network: 'solana', address: wallet.address });
  k.tokens.verifyAddressBySignature(key, role, { network: 'solana', address: wallet.address, signature: wallet.sign(ch.message) }, ACTOR);
  return wallet;
}
/** Mint de um ativo de reserva conhecido pelo leitor falso (decimais lidos "da rede"). */
export function addAssetMint(readerState, decimals = 6, symbol = 'USDT') {
  const mint = newSolWallet().address;
  readerState.tokens[mint] = { standard: 'SPL Token', decimals, name: symbol, symbol, totalSupplyRaw: '1000000000000000', authorities: {}, metadata: null, observedAt: { slot: 1 } };
  return mint;
}
