// Contas sintéticas para os testes: mesmos layouts da rede, montados byte a byte. Nenhum dado real, nenhuma chave.
import { createHash } from 'node:crypto';
import { addressToBytes, encodeBase58, findProgramAddress } from '../src/solana/keys.js';
import { METADATA_PROGRAM, POOL_STATE_DISCRIMINATOR, POOL_STATE_SIZE, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, VAULT_POOL_DISCRIMINATOR, VAULT_POOL_SIZE } from '../src/solana/layouts.js';

export const PROGRAM = '2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
/** Endereço determinístico a partir de um rótulo (não é chave de ninguém). */
export const addr = (label) => encodeBase58(createHash('sha256').update('kiryat-connect-test:' + label).digest());

const put = (d, o, address) => d.set(addressToBytes(address), o);
const put64 = (d, o, v) => { for (let i = 0; i < 8; i++) d[o + i] = Number((BigInt(v) >> BigInt(8 * i)) & 0xffn); };

export function mintAccount({ owner = TOKEN_PROGRAM, supply = 1_000_000_000n, decimals = 6, initialized = true, mintAuthority = null, freezeAuthority = null } = {}) {
  const d = new Uint8Array(82);
  if (mintAuthority) { d[0] = 1; put(d, 4, mintAuthority); }
  put64(d, 36, supply); d[44] = decimals; d[45] = initialized ? 1 : 0;
  if (freezeAuthority) { d[46] = 1; put(d, 50, freezeAuthority); }
  return { owner, data: d };
}
export function tokenAccount({ owner = TOKEN_PROGRAM, mint, authority, amount = 0n, state = 1 }) {
  const d = new Uint8Array(165);
  put(d, 0, mint); put(d, 32, authority); put64(d, 64, amount); d[108] = state;
  return { owner, data: d };
}
export function metadataAccount(mint, { name = 'Token Teste', symbol = 'TST', uri = 'https://exemplo.test/meta.json' } = {}) {
  const enc = new TextEncoder(), parts = [name, symbol, uri].map((s) => enc.encode(s));
  const d = new Uint8Array(65 + parts.reduce((n, p) => n + 4 + p.length, 0));
  d[0] = 4; put(d, 1, addr('update-authority')); put(d, 33, mint);
  let o = 65;
  for (const p of parts) { d[o] = p.length & 0xff; d[o + 1] = p.length >> 8; o += 4; d.set(p, o); o += p.length; }
  return { owner: METADATA_PROGRAM, data: d };
}
export const metadataAddress = (mint) => findProgramAddress(['metadata', addressToBytes(METADATA_PROGRAM), addressToBytes(mint)], METADATA_PROGRAM).address;

/** Cofre coerente (caminho `vault`): devolve as contas por endereço. */
export function vaultToken(label, { program = PROGRAM, reserveMint = USDC, initialPrice = 1_000_000n * 1_000_000_000n, decimals = 6, paused = false, completed = false, metadata = {} } = {}) {
  const mint = addr('mint:' + label);
  const pool = findProgramAddress(['mf_pool', addressToBytes(mint)], program);
  const tv = findProgramAddress(['token_vault', addressToBytes(pool.address)], program);
  const qv = findProgramAddress(['quote_vault', addressToBytes(pool.address)], program);
  const d = new Uint8Array(VAULT_POOL_SIZE);
  d.set(VAULT_POOL_DISCRIMINATOR, 0);
  put(d, 8, addr('vault-authority')); put(d, 72, mint); put(d, 104, reserveMint); put(d, 136, tv.address); put(d, 168, qv.address);
  d[200] = decimals; d[201] = 6; put64(d, 202, 1_000_000_000n); put64(d, 218, initialPrice);
  put(d, 226, addr('casa')); put(d, 258, addr('fee1'));
  d[326] = completed ? 1 : 0; d[335] = paused ? 1 : 0; d[384] = pool.bump; d[385] = tv.bump; d[386] = qv.bump;
  const accounts = {
    [pool.address]: { owner: program, data: d },
    [mint]: mintAccount({ decimals }),
    [tv.address]: tokenAccount({ mint, authority: pool.address, amount: 900_000_000n }),
    [qv.address]: tokenAccount({ mint: reserveMint, authority: pool.address, amount: 100_000_000n }),
  };
  if (metadata) accounts[metadataAddress(mint)] = metadataAccount(mint, metadata);
  return { mint, pool: pool.address, lockedTokenVault: tv.address, reserveVault: qv.address, accounts };
}

/** Pool coerente do caminho `issuer_pool` (Token-2022). */
export function issuerPoolToken(label, { program = PROGRAM, reserveMint = USDC, feeBps = 100 } = {}) {
  const mint = addr('mint2022:' + label), locked = addr('locked:' + label + ':' + reserveMint);
  const pool = findProgramAddress(['lp_pool', addressToBytes(mint), addressToBytes(reserveMint)], program);
  const rv = findProgramAddress(['reserve_vault', addressToBytes(pool.address)], program);
  const fv = findProgramAddress(['fee_vault', addressToBytes(pool.address)], program);
  const d = new Uint8Array(POOL_STATE_SIZE);
  d.set(POOL_STATE_DISCRIMINATOR, 0);
  put(d, 8, mint); put(d, 40, reserveMint); put(d, 72, locked); put(d, 104, rv.address); put(d, 136, fv.address);
  d[168] = 6; d[169] = 6; put64(d, 170, 1_000_000_000n); put64(d, 202, 1_000_000n); d[210] = feeBps & 0xff; d[211] = feeBps >> 8;
  put(d, 213, addr('pause-authority')); put(d, 245, addr('fee-authority'));
  d[309] = pool.bump; d[310] = rv.bump; d[311] = fv.bump;
  return {
    mint, pool: pool.address, reserveVault: rv.address, feeVault: fv.address,
    accounts: {
      [pool.address]: { owner: program, data: d },
      [mint]: mintAccount({ owner: TOKEN_2022_PROGRAM }),
      [locked]: tokenAccount({ owner: TOKEN_2022_PROGRAM, mint, authority: pool.address, amount: 1_000_000_000n }),
      [rv.address]: tokenAccount({ mint: reserveMint, authority: pool.address }),
    },
  };
}

/** RPC de mentira sobre um mapa endereço → conta. Mesma interface de createRpc. */
export function fakeRpc(accounts, { slot = 1000, program = PROGRAM, fail = false } = {}) {
  const state = { accounts, slot, fail, calls: 0 };
  const starts = (d, prefix) => prefix.every((b, i) => d[i] === b);
  const guard = () => { state.calls++; if (state.fail) { const e = new Error('RPC_UNAVAILABLE'); e.code = 'RPC_UNAVAILABLE'; throw e; } };
  return {
    state,
    async programAccounts(programId, prefix) { guard(); return Object.entries(state.accounts).filter(([, a]) => programId === program && a.owner === program && starts(a.data, prefix)).map(([address, a]) => ({ address, ...a })); },
    async accounts(addresses) { guard(); return { slot: state.slot, accounts: addresses.map((a) => state.accounts[a] ?? null) }; },
    async slot() { guard(); return state.slot; },
    async genesisHash() { guard(); return 'teste'; },
    health: () => [{ name: 'fake', ok: state.calls, failed: 0, lastOkAt: null, lastError: null }],
  };
}
