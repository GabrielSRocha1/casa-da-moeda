// Layouts das contas lidas na rede. Puro: recebe bytes, devolve campos. Nenhum número é presumido.
// Origem dos layouts (não alterar sem conferir o contrato):
//   cofre           backed-token-factory/programs/verum_protocol/src/vault/state.rs   (conta `Pool`, PDA ["mf_pool", mint])
//   emissor + pool  backed-token-factory/programs/verum_protocol/src/pool/state.rs    (conta `PoolState`, PDA ["lp_pool", mint, reserva])
import { createHash } from 'node:crypto';
import { encodeBase58 } from './keys.js';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const METADATA_PROGRAM = 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s';
export const isTokenProgram = (p) => p === TOKEN_PROGRAM || p === TOKEN_2022_PROGRAM;

/** Discriminador Anchor de uma conta: sha256("account:<Nome>")[0..8]. */
export const accountDiscriminator = (name) => new Uint8Array(createHash('sha256').update(`account:${name}`).digest().subarray(0, 8));
export const VAULT_POOL_DISCRIMINATOR = accountDiscriminator('Pool');
export const POOL_STATE_DISCRIMINATOR = accountDiscriminator('PoolState');
export const VAULT_POOL_SIZE = 387;
export const POOL_STATE_SIZE = 312;
/** Taxa do cofre: constantes de código do contrato (vault/math.rs), iguais na compra e na venda. */
export const VAULT_FEE_BPS = 200;
/** `initial_price` do cofre = unidades mínimas da reserva por 1 token inteiro × 1e9. */
export const VAULT_PRICE_SCALE = 1_000_000_000n;

const key = (d, o) => encodeBase58(d.subarray(o, o + 32));
const u64 = (d, o) => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(d[o + i]); return v; };
const u32 = (d, o) => (d[o] | (d[o + 1] << 8) | (d[o + 2] << 16) | (d[o + 3] << 24)) >>> 0;
const u16 = (d, o) => d[o] | (d[o + 1] << 8);
const startsWith = (d, prefix) => prefix.every((b, i) => d[i] === b);
const DEFAULT_KEY = '11111111111111111111111111111111';
const optional = (k) => (k === DEFAULT_KEY ? null : k);

/** Conta `Pool` do cofre. null se o tamanho ou o discriminador não baterem. */
export function decodeVaultPool(d) {
  if (d.length < VAULT_POOL_SIZE || !startsWith(d, VAULT_POOL_DISCRIMINATOR)) return null;
  return {
    authority: key(d, 8), pendingAuthority: optional(key(d, 40)),
    tokenMint: key(d, 72), reserveMint: key(d, 104), lockedTokenVault: key(d, 136), reserveVault: key(d, 168),
    tokenDecimals: d[200], reserveDecimals: d[201], maxSupply: u64(d, 202), initialPrice: u64(d, 218),
    casaRecipient: key(d, 226), feeRecipient1: key(d, 258), feeRecipient2: optional(key(d, 292)),
    mintingCompleted: d[326] === 1, paused: d[335] === 1,
    bump: d[384], lockedTokenVaultBump: d[385], reserveVaultBump: d[386],
  };
}

/** Conta `PoolState` do caminho emissor + pool. null se o tamanho ou o discriminador não baterem. */
export function decodePoolState(d) {
  if (d.length < POOL_STATE_SIZE || !startsWith(d, POOL_STATE_DISCRIMINATOR)) return null;
  return {
    tokenMint: key(d, 8), reserveMint: key(d, 40), lockedTokenVault: key(d, 72), reserveVault: key(d, 104), feeVault: key(d, 136),
    tokenDecimals: d[168], reserveDecimals: d[169], totalSupply: u64(d, 170), circulatingSupply: u64(d, 178), reserveBalance: u64(d, 186), feeBalance: u64(d, 194), initialPrice: u64(d, 202), buyFeeBps: u16(d, 210),
    buyPaused: d[212] === 1, pauseAuthority: key(d, 213), feeAuthority: key(d, 245), pendingFeeAuthority: optional(key(d, 277)),
    bump: d[309], reserveVaultBump: d[310], feeVaultBump: d[311],
  };
}

/** Mint (SPL Token e Token-2022 têm o mesmo começo). null se curto demais. */
export function decodeMint(d) {
  if (d.length < 82) return null;
  const opt = (o) => (u32(d, o) === 1 ? key(d, o + 4) : null);
  return { mintAuthority: opt(0), supply: u64(d, 36), decimals: d[44], initialized: d[45] === 1, freezeAuthority: opt(46) };
}

/** Conta de tokens. `state`: 0 não inicializada, 1 inicializada, 2 congelada. */
export function decodeTokenAccount(d) {
  if (d.length < 165) return null;
  return { mint: key(d, 0), owner: key(d, 32), amount: u64(d, 64), state: d[108] };
}

/** Metaplex Token Metadata: nome, símbolo e URI. null se não for a conta de metadados deste mint. */
export function decodeMetadata(d, mint) {
  try {
    if (d.length < 69 || key(d, 33) !== mint) return null;
    let o = 65;
    const dec = new TextDecoder();
    const str = () => {
      const len = u32(d, o); o += 4;
      if (len > 1024 || o + len > d.length) throw new Error('layout');
      const s = dec.decode(d.subarray(o, o + len)).replace(/\0+$/g, '').trim(); o += len;
      return s;
    };
    const name = str(), symbol = str(), uri = str();
    return { updateAuthority: key(d, 1), name: name || null, symbol: symbol || null, uri: uri || null };
  } catch { return null; }
}

/** Extensões de um mint Token-2022 (lista TLV depois dos 165 bytes de base). Mint clássico → []. null = ilegível. */
export const MINT_EXTENSIONS = {
  1: 'transfer_fee', 3: 'mint_close_authority', 4: 'confidential_transfer', 6: 'default_account_state', 9: 'non_transferable',
  10: 'interest_bearing', 12: 'permanent_delegate', 14: 'transfer_hook', 16: 'confidential_transfer_fee', 18: 'metadata_pointer',
  19: 'token_metadata', 20: 'group_pointer', 21: 'token_group', 22: 'group_member_pointer', 23: 'token_group_member',
};
export function decodeMintExtensions(d) {
  if (d.length <= 82) return [];
  if (d.length < 166 || d[165] !== 1) return null; // 1 = conta do tipo Mint
  const out = [];
  let o = 166;
  while (o + 4 <= d.length) {
    const type = u16(d, o), len = u16(d, o + 2);
    if (type === 0) break; // não inicializado: fim da lista
    if (o + 4 + len > d.length) return null;
    const body = d.subarray(o + 4, o + 4 + len), ext = { type, name: MINT_EXTENSIONS[type] ?? `unknown_${type}` };
    const at = (p) => (body.length >= p + 32 ? optional(key(body, p)) : null);
    if (type === 3) ext.closeAuthority = at(0);
    if (type === 12) ext.delegate = at(0);
    if (type === 14) { ext.authority = at(0); ext.hookProgram = at(32); }
    out.push(ext);
    o += 4 + len;
  }
  return out;
}

/** Programa atualizável: a conta do programa aponta para a conta de dados, que guarda quem pode atualizar. */
export const UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';
export const decodeProgram = (d) => (d.length >= 36 && u32(d, 0) === 2 ? { programData: key(d, 4) } : null);
export const decodeProgramData = (d) => (d.length >= 45 && u32(d, 0) === 3 ? { lastDeploySlot: u64(d, 4), upgradeAuthority: d[12] === 1 ? key(d, 13) : null } : null);

/** Inteiro em unidades mínimas → texto decimal, sem float. */
export function units(value, decimals) {
  const neg = value < 0n, s = (neg ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, s.length - decimals), frac = decimals ? s.slice(-decimals).replace(/0+$/, '') : '';
  return (neg ? '-' : '') + whole + (frac ? '.' + frac : '');
}
