import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CODECS as C, eip55, stellarEncode } from '../src/core/codecs.ts';
import { DEFAULT_NETWORKS } from '../src/networks/catalog.ts';
import { keccak256, sha256 } from '../src/util/codecs.ts';
import { amountFromDecimal, amountFromRaw, formatUnits, parseUnits, RawNumber, toDecimalString } from '../src/model/amount.ts';
import { parseJsonLossless } from '../src/util/json.ts';
import { tsFromRippleSeconds, tsFromMicros } from '../src/util/time.ts';

const net = (id: string) => DEFAULT_NETWORKS.find((n) => n.networkId === id)!;
const addr = (id: string, s: string) => C[net(id).family]!.address(s, net(id));
const throwsCode = (f: () => unknown, code: string) => assert.throws(f, (e: any) => e.code === code);

describe('primitivas criptográficas (vetores públicos)', () => {
  it('keccak-256 de entrada vazia', () => assert.equal(keccak256(Buffer.alloc(0)).toString('hex'), 'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470'));
  it('keccak-256 de "abc"', () => assert.equal(keccak256(Buffer.from('abc')).toString('hex'), '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45'));
  it('sha-256 de "abc"', () => assert.equal(Buffer.from(sha256(Buffer.from('abc'))).toString('hex'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'));
});

describe('endereços por família', () => {
  it('EVM: EIP-55 (vetor oficial) e aceita minúsculas', () => {
    assert.equal(eip55('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed'), '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
    assert.equal(addr('ethereum', '0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed').canonical, '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed');
  });
  it('EVM: rejeita checksum inválido em endereço misto e tamanho errado', () => {
    throwsCode(() => addr('ethereum', '0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'), 'invalid_address');
    throwsCode(() => addr('ethereum', '0x1234'), 'invalid_address');
  });
  it('Bitcoin: P2PKH, bech32 e taproot (bech32m)', () => {
    assert.equal(addr('bitcoin', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa').format, 'p2pkh');
    assert.equal(addr('bitcoin', 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq').format, 'p2wpkh');
    assert.match(addr('bitcoin', 'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0').format, /taproot|p2tr/);
  });
  it('Bitcoin: rejeita endereço testnet e checksum quebrado', () => {
    throwsCode(() => addr('bitcoin', 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'), 'invalid_address');
    throwsCode(() => addr('bitcoin', '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNb'), 'invalid_address');
  });
  it('Solana, TRON, XRPL, Stellar, Polkadot, Cardano, TON, Sui', () => {
    assert.equal(addr('solana', '11111111111111111111111111111111').canonical, '11111111111111111111111111111111');
    assert.equal(addr('tron', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t').canonical, 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t');
    assert.equal(addr('xrp-ledger', 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh').canonical, 'rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh');
    assert.equal(addr('stellar', 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7').canonical, 'GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN7');
    assert.equal(addr('polkadot', '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5').canonical, '15oF4uVJwmo4TdGW7VfQxNLavjCXviqxT9S1MgbjMNHr6Sp5');
    assert.equal(addr('cardano', 'addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x').format, 'shelley');
    assert.match(addr('ton', 'EQCD39VS5jcptHL8vMjEXrzGaRcCVYto7HUn4bpAOg8xqB2N').canonical, /^0:[0-9a-f]{64}$/);
    assert.equal(addr('sui', '0x2').canonical, '0x' + '0'.repeat(63) + '2');
    assert.equal(addr('aptos', '0x1').canonical, '0x' + '0'.repeat(63) + '1');
  });
  it('Stellar: gera e valida endereço G; rejeita checksum quebrado', () => {
    const g = stellarEncode(Buffer.alloc(32, 7));
    assert.equal(addr('stellar', g).format.length > 0, true);
    throwsCode(() => addr('stellar', g.slice(0, -1) + (g.endsWith('A') ? 'B' : 'A')), 'invalid_address');
  });
  it('rejeita endereço de outra família', () => {
    throwsCode(() => addr('solana', '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed'), 'invalid_address');
    throwsCode(() => addr('ethereum', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'), 'invalid_address');
    throwsCode(() => addr('xrp-ledger', 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'), 'invalid_address');
  });
});

describe('hashes de transação', () => {
  const h = 'ab'.repeat(32);
  it('EVM exige 0x + 32 bytes e normaliza para minúsculas', () => {
    assert.equal(C.evm!.txHash('0x' + h.toUpperCase(), net('ethereum')), '0x' + h);
    throwsCode(() => C.evm!.txHash(h, net('ethereum')), 'invalid_hash');
    throwsCode(() => C.evm!.txHash('0x12', net('ethereum')), 'invalid_hash');
  });
  it('Bitcoin e Cardano: 32 bytes sem prefixo; XRPL em maiúsculas', () => {
    assert.equal(C.bitcoin!.txHash(h.toUpperCase(), net('bitcoin')), h);
    assert.equal(C.xrpl!.txHash(h, net('xrp-ledger')), h.toUpperCase());
  });
  it('TON aceita hex e base64 e converte para hex', () => {
    const b64 = Buffer.from(h, 'hex').toString('base64');
    assert.equal(C.ton!.txHash(b64, net('ton')), h);
    assert.equal(C.ton!.txHash(h, net('ton')), h);
  });
  it('rejeita lixo e tentativas de injeção em caminho', () => {
    throwsCode(() => C.bitcoin!.txHash('../../etc/passwd', net('bitcoin')), 'invalid_hash');
    throwsCode(() => C.stellar!.txHash(h + '/../x', net('stellar')), 'invalid_hash');
  });
});

describe('precisão numérica', () => {
  it('JSON sem perda: inteiros grandes e decimais viram RawNumber', () => {
    const o: any = parseJsonLossless('{"a":18446744073709551615,"b":0.00000001,"c":12,"d":1e21,"e":"x"}');
    assert.ok(o.a instanceof RawNumber && o.a.text === '18446744073709551615');
    assert.ok(o.b instanceof RawNumber && o.b.text === '0.00000001');
    assert.equal(o.c, 12);
    assert.ok(o.d instanceof RawNumber);
    assert.equal(o.e, 'x');
  });
  it('Amount exato com 8 casas (BTC) e 18 casas (ETH)', () => {
    assert.deepEqual(amountFromDecimal(new RawNumber('0.00000001'), 8), { raw: '1', decimals: 8, value: '0.00000001' });
    assert.deepEqual(amountFromRaw(1n, 18), { raw: '1', decimals: 18, value: '0.000000000000000001' });
    assert.equal(amountFromRaw(123456789012345678901234567890n, 18).value, '123456789012.34567890123456789');
  });
  it('sem decimals não inventa escala; valor decimal nativo preserva texto', () => {
    assert.deepEqual(amountFromRaw(1500n, null), { raw: '1500', decimals: null, value: '1500' });
    assert.deepEqual(amountFromDecimal('123456789012345.67', null), { raw: null, decimals: null, value: '123456789012345.67' });
  });
  it('negativos, zeros à direita e notação científica', () => {
    assert.equal(formatUnits(-1500000n, 6), '-1.5');
    assert.equal(toDecimalString('1.2300'), '1.23');
    assert.equal(toDecimalString('1.5e-7'), '0.00000015');
    assert.equal(toDecimalString('1e3'), '1000');
    assert.equal(amountFromRaw(-5n, 8).value, '-0.00000005');
  });
  it('parseUnits não arredonda: mais casas que decimals falha', () => {
    assert.equal(parseUnits('1.5', 6), 1500000n);
    assert.throws(() => parseUnits('0.0000001', 6), RangeError);
  });
  it('rejeita números inseguros e lixo', () => {
    assert.throws(() => amountFromRaw(2 ** 60, 8), RangeError);
    assert.throws(() => toDecimalString('abc'), RangeError);
    assert.throws(() => amountFromRaw('12.5', 8), RangeError);
  });
});

describe('tempo', () => {
  it('época do XRP Ledger e microssegundos', () => {
    assert.equal(tsFromRippleSeconds(0)?.iso, '2000-01-01T00:00:00.000Z');
    assert.equal(tsFromMicros('1700000000123456')?.unixMs, 1700000000123);
  });
});
