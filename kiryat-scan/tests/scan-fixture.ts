import { createChainIntelligence, DEFAULT_NETWORKS, ChainIntelError, FEATURES, amountFromRaw, type Block, type Capability, type CapabilityMatrix, type Feature, type NetworkInfo, type Page, type Transaction, type Transfer, type Wallet } from '../src/index.ts';
import type { ScanBackend } from '../src/scan/index.ts';
import { FakeTransport } from './helpers.ts';
import { eip55 } from '../src/core/codecs.ts';

export const ETH = 'ethereum';
export const SOL = 'solana';
export const ADDR = eip55('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed');
export const ADDR2 = eip55('0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359');
export const TOKEN = eip55('0xdac17f958d2ee523a2206206994597c13d831ec7');
export const TXH = '0x' + 'ab'.repeat(32);
export const BLH = '0x' + '11'.repeat(32);
const sup: Capability = { level: 'supported' };
export const caps = (o: Partial<Record<Feature, Capability>> = {}): CapabilityMatrix => Object.fromEntries(FEATURES.map((f) => [f, o[f] ?? sup])) as CapabilityMatrix;
const iso = (s: number) => ({ unixMs: s * 1000, iso: new Date(s * 1000).toISOString() });

export interface Calls { [k: string]: number }
export interface StubData {
  head: number;
  blocks: Map<string, Block>;
  txs: Map<string, Transaction>;
  wallets: Map<string, Wallet>;
  history: Transaction[];
  transfers: Transfer[];
  failing: Set<string>;
  calls: Calls;
}
export function stub(o: { ethCaps?: Partial<Record<Feature, Capability>>; solCaps?: Partial<Record<Feature, Capability>>; enableBitcoin?: boolean } = {}) {
  const real = createChainIntelligence({ networks: [], transport: new FakeTransport(() => undefined) });
  const d: StubData = { head: 1000, blocks: new Map(), txs: new Map(), wallets: new Map(), history: [], transfers: [], failing: new Set(), calls: {} };
  const mkBlock = (n: number, txs: string[] = []): Block => ({ network: ETH, number: String(n), hash: n === 100 ? BLH : '0x' + n.toString(16).padStart(64, '0'), parentHash: '0x' + (n - 1).toString(16).padStart(64, '0'), timestamp: iso(1_700_000_000 + n * 12), transactionCount: txs.length, transactionHashes: txs, finality: n <= 990 ? 'finalized' : 'unconfirmed', native: { miner: ADDR2, gasUsed: '0x5208', size: 1234, nested: { x: 1 }, extraData: 'x'.repeat(300) } });
  for (let n = 980; n <= 1000; n++) d.blocks.set(String(n), mkBlock(n, n === 1000 ? [TXH, '0x' + 'cd'.repeat(32)] : []));
  d.blocks.set('100', mkBlock(100, Array.from({ length: 60 }, (_, i) => '0x' + i.toString(16).padStart(64, '0'))));
  const tx = (hash: string, block: number, status: Transaction['status'] = 'success'): Transaction => ({ network: ETH, hash, status, nativeStatus: '0x1', finality: block <= 990 ? 'finalized' : 'unconfirmed', block: { number: String(block), hash: null }, index: 2, timestamp: iso(1_700_000_000 + block * 12), from: ADDR, to: ADDR2, value: amountFromRaw('1000000000000000000', 18), fee: amountFromRaw('21000000000000', 18), kind: 'eip1559', native: { type: '0x2' } });
  d.txs.set(TXH, tx(TXH, 1000));
  d.txs.set('0x' + 'cd'.repeat(32), tx('0x' + 'cd'.repeat(32), 1000, 'failed'));
  d.txs.set('0x' + 'ee'.repeat(32), tx('0x' + 'ee'.repeat(32), 500));
  d.wallets.set(ADDR, { network: ETH, address: ADDR, exists: null, isContract: false, nativeBalance: amountFromRaw('2500000000000000000', 18), sequence: '5', native: {} });
  d.wallets.set(TOKEN, { network: ETH, address: TOKEN, exists: null, isContract: true, nativeBalance: amountFromRaw('0', 18), sequence: null, native: {} });
  for (let i = 0; i < 6; i++) d.history.push({ ...tx('0x' + (0x70 + i).toString(16).repeat(32), 900 + i * 10, i % 3 === 0 ? 'failed' : 'success') });
  d.transfers.push({ network: ETH, txHash: TXH, index: '0', kind: 'transfer', from: ADDR, to: ADDR2, asset: { kind: 'token', id: TOKEN, symbol: 'USDT', decimals: 6, standard: 'erc20' }, amount: amountFromRaw('1500000', 6), block: { number: '1000', hash: null }, timestamp: iso(1_700_012_000), native: {} });

  const count = (k: string) => { d.calls[k] = (d.calls[k] ?? 0) + 1; if (d.failing.has(k)) throw new ChainIntelError('upstream_unavailable', `${k} unavailable`, { network: ETH }); };
  const notFound = (what: string) => new ChainIntelError('not_found', `${what} not found`);
  const info = (id: string): NetworkInfo => {
    const desc = DEFAULT_NETWORKS.find((n) => n.networkId === id)!;
    const configured = id === ETH || id === SOL || (o.enableBitcoin && id === 'bitcoin');
    return { descriptor: desc, configured: !!configured, status: configured ? (id === ETH ? 'ready' : 'identity-unchecked') : 'not-configured', verification: configured ? 'fixture' : null, capabilities: configured ? (id === ETH ? caps(o.ethCaps) : caps(o.solCaps)) : null, notices: [] };
  };
  const page = <T>(items: T[], cursor?: string, limit = 25): Page<T> => { const off = cursor ? Number(cursor) : 0; return { items: items.slice(off, off + limit), nextCursor: off + limit < items.length ? String(off + limit) : null, warnings: [] }; };
  const backend: ScanBackend = {
    listNetworks: () => DEFAULT_NETWORKS.map((n) => info(n.networkId)),
    detectAddress: (s) => real.detectAddress(s),
    normalizeAddress: (n, a) => real.normalizeAddress(n, a),
    async getBlock(n, ref = 'latest') { count('getBlock'); if (n !== ETH) throw notFound('block'); const key = ref === 'latest' ? String(d.head) : ref === 'finalized' ? '990' : typeof ref === 'string' ? (ref === BLH ? '100' : ref) : 'number' in ref ? ref.number : ref.hash === BLH ? '100' : ref.hash; const b = d.blocks.get(key); if (!b) throw notFound('block'); return b; },
    async getTransaction(n, h) { count('getTransaction'); const t = n === ETH ? d.txs.get(h) : undefined; if (!t) throw notFound('transaction'); return t; },
    async getWallet(n, a) { count('getWallet'); const w = n === ETH ? d.wallets.get(a) : undefined; if (!w) { if (n === ETH) return { network: n, address: a, exists: null, isContract: false, nativeBalance: amountFromRaw('0', 18), sequence: '0', native: {} }; throw notFound('wallet'); } return w; },
    async getBalance() { throw new Error('unused'); },
    async getTokenBalances(n, a) { count('getTokenBalances'); return { items: [{ network: n, address: a, asset: { kind: 'token', id: TOKEN, symbol: 'USDT', decimals: 6, standard: 'erc20' }, amount: amountFromRaw('2000000', 6), atBlock: null, native: {} }], nextCursor: null, warnings: [] }; },
    async getToken(n, id) { count('getToken'); if (id.toLowerCase() !== TOKEN.toLowerCase()) throw notFound('token'); return { network: n, id: TOKEN, standard: 'erc20', symbol: 'USDT', name: 'Tether USD', decimals: 6, totalSupply: amountFromRaw('1000000000', 6), native: {} }; },
    async getContract(n, a) { count('getContract'); const isC = a === TOKEN; return { network: n, address: a, kind: 'contract', isContract: isC, codeSize: isC ? 4000 : 0, codeHash: isC ? '0xabc' : null, standards: isC ? ['erc20'] : [], implementation: null, native: {} }; },
    async getTransfers(n, q) { count('getTransfers'); if (n !== ETH) throw new ChainIntelError('unsupported_feature', 'transfers not supported here'); const f = d.transfers.filter((t) => (!q.txHash || t.txHash === q.txHash) && (!q.asset || t.asset.id === q.asset) && (!q.address || t.from === q.address || t.to === q.address)); return page(f, q.cursor, q.limit); },
    async getNfts() { count('getNfts'); return { items: [], nextCursor: null, warnings: [] }; },
    async getEvents(n, q) { count('getEvents'); return { items: q.txHash === TXH || q.emitter ? [{ network: n, txHash: TXH, index: '0', emitter: TOKEN, name: 'Transfer', fields: { value: '1500000' }, block: { number: '1000', hash: null }, timestamp: null, native: {} }] : [], nextCursor: null, warnings: [] }; },
    async getFees() { count('getFees'); return { network: ETH, model: 'eip1559', asOf: null, tiers: [{ label: 'standard', price: amountFromRaw('1000000000', 9), unit: 'gwei' }], parameters: {}, native: {} }; },
    async getHistory(n, a, q = {}) { count('getHistory'); if (n !== ETH) throw new ChainIntelError('unsupported_feature', 'history not supported here'); return page(d.history.map((t) => ({ network: ETH, hash: t.hash, status: t.status, block: t.block, timestamp: t.timestamp, cursor: null, native: {} })), q.cursor, q.limit); },
  };
  return { backend, d, real };
}
