import { createHash } from 'node:crypto';
import { ChainIntelError } from '../model/errors.ts';
import type { AddressInfo, Family, NetworkDescriptor } from '../model/types.ts';
import {
  B58_RIPPLE, base32Decode, base32Encode, base58CheckDecode, base58CheckEncode, base58Decode, base58Encode, bech32Decode, convertBits, crc16xmodem, hexToBytes, isHex, keccak256,
} from '../util/codecs.ts';

/** Normalização de endereços, hashes e ids de ativos por família. Famílias novas registram o seu codec. */
export interface FamilyCodec {
  address(input: string, d: NetworkDescriptor): AddressInfo;
  txHash(input: string, d: NetworkDescriptor): string;
  /** Normaliza o identificador de um token/ativo (contrato, mint, coinType, unit…). */
  tokenId(input: string, d: NetworkDescriptor): string;
}

const badAddr = (d: NetworkDescriptor, why: string): never => {
  throw new ChainIntelError('invalid_address', `invalid ${d.networkId} address: ${why}`, { network: d.networkId });
};
const badHash = (d: NetworkDescriptor, why: string): never => {
  throw new ChainIntelError('invalid_hash', `invalid ${d.networkId} transaction hash: ${why}`, { network: d.networkId });
};
const info = (input: string, canonical: string, format: string, family: Family): AddressInfo => ({ original: input, canonical, format, family });
const hex64 = (d: NetworkDescriptor, s: string, prefix: boolean, upper = false): string => {
  const t = s.trim();
  const body = prefix ? (/^0x/i.test(t) ? t.slice(2) : badHash(d, 'expected 0x-prefixed 32-byte hex')) : t;
  if (!isHex(body, 32)) return badHash(d, 'expected 32-byte hex');
  const n = upper ? body.toUpperCase() : body.toLowerCase();
  return prefix ? `0x${n}` : n;
};
const safeId = (d: NetworkDescriptor, s: string): string => {
  const t = s.trim();
  if (t.length === 0 || t.length > 300 || !/^[\w:.\-<>,\s]+$/.test(t)) throw new ChainIntelError('invalid_input', 'invalid asset identifier', { network: d.networkId });
  return t;
};

// ───────────── EVM ─────────────
export function eip55(addressHex: string): string {
  const lower = addressHex.toLowerCase().replace(/^0x/, '');
  const h = keccak256(Buffer.from(lower, 'ascii')).toString('hex');
  let out = '0x';
  for (let i = 0; i < 40; i++) out += parseInt(h[i]!, 16) >= 8 ? lower[i]!.toUpperCase() : lower[i]!;
  return out;
}
const evmAddress = (s: string, d: NetworkDescriptor): AddressInfo => {
  const t = s.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(t)) return badAddr(d, 'expected 0x + 40 hex');
  const body = t.slice(2);
  const mixed = body !== body.toLowerCase() && body !== body.toUpperCase();
  const canonical = eip55(t);
  if (mixed && canonical !== t) return badAddr(d, 'EIP-55 checksum mismatch');
  return info(s, canonical, mixed ? 'eip55' : 'hex', d.family);
};
const evm: FamilyCodec = { address: evmAddress, txHash: (s, d) => hex64(d, s, true), tokenId: (s, d) => evmAddress(s, d).canonical };

// ───────────── Bitcoin ─────────────
interface BtcParams { hrp: string; p2pkh: number; p2sh: number }
const btcParams = (d: NetworkDescriptor): BtcParams => (d.params.bitcoin as BtcParams | undefined) ?? { hrp: 'bc', p2pkh: 0, p2sh: 5 };
const bitcoin: FamilyCodec = {
  address(s, d) {
    const t = s.trim();
    const p = btcParams(d);
    const b58 = base58CheckDecode(t);
    if (b58) {
      if (b58.length !== 21) return badAddr(d, 'bad base58 payload length');
      if (b58[0] === p.p2pkh) return info(s, t, 'p2pkh', d.family);
      if (b58[0] === p.p2sh) return info(s, t, 'p2sh', d.family);
      return badAddr(d, 'address version does not belong to this network');
    }
    const bech = bech32Decode(t);
    if (!bech) return badAddr(d, 'not base58check or bech32');
    if (bech.hrp !== p.hrp) return badAddr(d, `expected hrp "${p.hrp}"`);
    const ver = bech.words[0];
    const prog = convertBits(bech.words.slice(1), 5, 8, false);
    if (ver === undefined || ver > 16 || !prog || prog.length < 2 || prog.length > 40) return badAddr(d, 'bad witness program');
    if (ver === 0) {
      if (bech.variant !== 'bech32' || (prog.length !== 20 && prog.length !== 32)) return badAddr(d, 'bad v0 witness program');
      return info(s, t.toLowerCase(), prog.length === 20 ? 'p2wpkh' : 'p2wsh', d.family);
    }
    if (bech.variant !== 'bech32m') return badAddr(d, 'v1+ requires bech32m');
    return info(s, t.toLowerCase(), ver === 1 && prog.length === 32 ? 'p2tr' : `witness-v${ver}`, d.family);
  },
  txHash: (s, d) => hex64(d, s, false),
  tokenId: (s, d) => badAddr(d, 'bitcoin has no token ids'),
};

// ───────────── Solana ─────────────
const solAddress = (s: string, d: NetworkDescriptor): AddressInfo => {
  const raw = base58Decode(s.trim());
  if (!raw || raw.length !== 32) return badAddr(d, 'expected base58 of 32 bytes');
  return info(s, s.trim(), 'base58', d.family);
};
const solana: FamilyCodec = {
  address: solAddress,
  txHash(s, d) {
    const raw = base58Decode(s.trim());
    if (!raw || raw.length !== 64) return badHash(d, 'expected base58 signature of 64 bytes');
    return s.trim();
  },
  tokenId: (s, d) => solAddress(s, d).canonical,
};

// ───────────── TRON ─────────────
export const tronHexToBase58 = (hex41: string): string => base58CheckEncode(hexToBytes(hex41));
const tronAddress = (s: string, d: NetworkDescriptor): AddressInfo => {
  const t = s.trim();
  if (/^(0x)?41[0-9a-fA-F]{40}$/.test(t)) return info(s, tronHexToBase58(t.replace(/^0x/i, '')), 'hex', d.family);
  const p = base58CheckDecode(t);
  if (!p || p.length !== 21 || p[0] !== 0x41) return badAddr(d, 'expected base58check address starting with T');
  return info(s, t, 'base58check', d.family);
};
const tron: FamilyCodec = {
  address: tronAddress,
  txHash: (s, d) => hex64(d, s, false),
  tokenId(s, d) {
    const t = s.trim();
    return /^\d{1,12}$/.test(t) ? t : tronAddress(t, d).canonical; // TRC-10 usa id numérico
  },
};

// ───────────── XRP Ledger ─────────────
const xrplAddress = (s: string, d: NetworkDescriptor): AddressInfo => {
  const t = s.trim();
  if (/^[XT][1-9A-HJ-NP-Za-km-z]{46}$/.test(t)) return badAddr(d, 'X-address is not accepted; use the classic r-address (decode it first)');
  const p = base58CheckDecode(t, B58_RIPPLE);
  if (!p || p.length !== 21 || p[0] !== 0) return badAddr(d, 'expected classic r-address');
  return info(s, t, 'classic', d.family);
};
const xrpl: FamilyCodec = {
  address: xrplAddress,
  txHash: (s, d) => hex64(d, s, false, true),
  tokenId(s, d) {
    const [cur, issuer, ...rest] = s.trim().split('.');
    if (!cur || !issuer || rest.length || !/^([A-Za-z0-9<>(){}[\]|?!@#$%^&*]{3}|[0-9A-Fa-f]{40})$/.test(cur) || cur.toUpperCase() === 'XRP') throw new ChainIntelError('invalid_input', 'XRPL token id must be "CURRENCY.rIssuer"', { network: d.networkId });
    return `${cur.length === 40 ? cur.toUpperCase() : cur}.${xrplAddress(issuer, d).canonical}`;
  },
};

// ───────────── TON ─────────────
function tonAddress(s: string, d: NetworkDescriptor): AddressInfo {
  const t = s.trim();
  const raw = /^(-?\d+):([0-9a-fA-F]{64})$/.exec(t);
  if (raw) return info(s, `${raw[1]}:${raw[2]!.toLowerCase()}`, 'raw', d.family);
  if (!/^[A-Za-z0-9_\-+/]{48}$/.test(t)) return badAddr(d, 'expected raw "wc:hex" or 48-char user-friendly');
  const b = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (b.length !== 36) return badAddr(d, 'bad length');
  const crc = (b[34]! << 8) | b[35]!;
  if (crc16xmodem(b.subarray(0, 34)) !== crc) return badAddr(d, 'checksum mismatch');
  const tag = b[0]! & 0x7f;
  if (tag !== 0x11 && tag !== 0x51) return badAddr(d, 'unknown address tag');
  const wc = b.readInt8(1);
  return info(s, `${wc}:${b.subarray(2, 34).toString('hex')}`, tag === 0x11 ? 'user-friendly-bounceable' : 'user-friendly-non-bounceable', d.family);
}
const ton: FamilyCodec = {
  address: tonAddress,
  txHash(s, d) {
    const t = s.trim();
    if (isHex(t, 32)) return t.toLowerCase();
    if (/^[A-Za-z0-9+/_-]{43}=?$/.test(t)) {
      const b = Buffer.from(t.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
      if (b.length === 32) return b.toString('hex');
    }
    return badHash(d, 'expected 32-byte hex or base64');
  },
  tokenId: (s, d) => tonAddress(s, d).canonical,
};

// ───────────── Sui / Aptos (0x + hex, preenchimento à esquerda) ─────────────
const move = (s: string, d: NetworkDescriptor): AddressInfo => {
  const t = s.trim();
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(t)) return badAddr(d, 'expected 0x + up to 64 hex');
  return info(s, `0x${t.slice(2).toLowerCase().padStart(64, '0')}`, 'hex', d.family);
};
const sui: FamilyCodec = {
  address: move,
  txHash(s, d) {
    const raw = base58Decode(s.trim());
    if (!raw || raw.length !== 32) return badHash(d, 'expected base58 digest of 32 bytes');
    return s.trim();
  },
  tokenId: (s, d) => safeId(d, s), // coinType completo, ex.: 0x2::sui::SUI
};
const aptos: FamilyCodec = { address: move, txHash: (s, d) => hex64(d, s, true), tokenId: (s, d) => safeId(d, s) };

// ───────────── Cardano ─────────────
const cardanoAddress = (s: string, d: NetworkDescriptor): AddressInfo => {
  const t = s.trim();
  const b = bech32Decode(t, 130);
  if (b) {
    const test = d.environment !== 'mainnet';
    const ok = b.variant === 'bech32' && (test ? ['addr_test', 'stake_test'] : ['addr', 'stake']).includes(b.hrp);
    if (!ok) return badAddr(d, 'wrong bech32 hrp for this network');
    return info(s, t.toLowerCase(), b.hrp.startsWith('stake') ? 'stake' : 'shelley', d.family);
  }
  if (/^(Ae2|DdzFF)[1-9A-HJ-NP-Za-km-z]{40,}$/.test(t) && base58Decode(t)) return info(s, t, 'byron-unchecked', d.family);
  return badAddr(d, 'expected bech32 addr1…/stake1… or Byron');
};
const cardano: FamilyCodec = {
  address: cardanoAddress,
  txHash: (s, d) => hex64(d, s, false),
  tokenId(s, d) {
    const t = s.trim().toLowerCase();
    if (t === 'lovelace') return t;
    if (!isHex(t) || t.length < 56 || t.length > 120) throw new ChainIntelError('invalid_input', 'Cardano unit must be policyId(56 hex)+assetName(hex)', { network: d.networkId });
    return t;
  },
};

// ───────────── Stellar ─────────────
function stellarAddress(s: string, d: NetworkDescriptor): AddressInfo {
  const t = s.trim();
  if (t.startsWith('M')) return badAddr(d, 'muxed (M…) addresses are not supported; use the G… account');
  if (t.startsWith('C')) return badAddr(d, 'contract (C…) addresses are not supported (Soroban RPC is not implemented)');
  if (!/^G[A-Z2-7]{55}$/.test(t)) return badAddr(d, 'expected G… strkey');
  const b = base32Decode(t);
  if (!b || b.length !== 35 || b[0] !== 6 << 3) return badAddr(d, 'bad strkey');
  if (crc16xmodem(b.subarray(0, 33)) !== (b[33]! | (b[34]! << 8))) return badAddr(d, 'checksum mismatch');
  return info(s, t, 'strkey', d.family);
}
export const stellarEncode = (pub32: Uint8Array): string => {
  const body = Buffer.concat([Buffer.from([6 << 3]), pub32]);
  const c = crc16xmodem(body);
  return base32Encode(Buffer.concat([body, Buffer.from([c & 0xff, c >> 8])]));
};
const stellar: FamilyCodec = {
  address: stellarAddress,
  txHash: (s, d) => hex64(d, s, false),
  tokenId(s, d) {
    const t = s.trim();
    if (t === 'native') return t;
    const [code, issuer, ...rest] = t.split(':');
    if (!code || !issuer || rest.length || !/^[A-Za-z0-9]{1,12}$/.test(code)) throw new ChainIntelError('invalid_input', 'Stellar asset must be "CODE:ISSUER"', { network: d.networkId });
    return `${code}:${stellarAddress(issuer, d).canonical}`;
  },
};

// ───────────── Polkadot (SS58) ─────────────
export function ss58Encode(prefix: number, pub32: Uint8Array): string {
  if (prefix < 0 || prefix > 63) throw new RangeError('only simple SS58 prefixes (0–63) are supported');
  const body = Buffer.concat([Buffer.from([prefix]), pub32]);
  const sum = createHash('blake2b512').update(Buffer.concat([Buffer.from('SS58PRE'), body])).digest().subarray(0, 2);
  return base58Encode(Buffer.concat([body, sum]));
}
function polkadotAddress(s: string, d: NetworkDescriptor): AddressInfo {
  const t = s.trim();
  const raw = base58Decode(t);
  if (!raw || raw.length !== 35 || raw[0]! > 63) return badAddr(d, 'expected SS58 with a 32-byte account id');
  const sum = createHash('blake2b512').update(Buffer.concat([Buffer.from('SS58PRE'), raw.subarray(0, 33)])).digest().subarray(0, 2);
  if (!sum.equals(raw.subarray(33))) return badAddr(d, 'checksum mismatch');
  const prefix = Number(d.params.ss58Prefix ?? 0);
  return info(s, ss58Encode(prefix, raw.subarray(1, 33)), raw[0] === prefix ? 'ss58' : `ss58-prefix-${raw[0]}-converted`, d.family);
}
const polkadot: FamilyCodec = { address: polkadotAddress, txHash: (s, d) => hex64(d, s, true), tokenId: (s, d) => badAddr(d, 'only the native asset is supported') };

export const DEFAULT_CODECS: Record<string, FamilyCodec> = { evm, bitcoin, solana, tron, xrpl, ton, sui, aptos, cardano, stellar, polkadot };
