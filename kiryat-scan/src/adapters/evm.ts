import { ChainIntelError } from '../model/errors.ts';
import type {
  AssetQuery, Balance, Block, BlockRef, ChainEvent, Contract, EventQuery, FeeEstimate, Finality, Nft, Page, PageQuery, Token, Transaction, TransactionSummary, Transfer, TransferQuery, Wallet,
  NetworkDescriptor, TxStatus,
} from '../model/types.ts';
import { amountFromRaw } from '../model/amount.ts';
import { JsonRpcClient, RpcError, type EndpointPool } from '../transport/http.ts';
import type { AdapterContext, ChainAdapter, NetworkIdentityCheck } from '../core/adapter.ts';
import { U, P, S, matrix, monitoringFrom, clampLimit } from '../core/adapter.ts';
import { asArr, asObj, str, toInt, strictObj } from '../util/json.ts';
import { tsFromSeconds } from '../util/time.ts';
import { eip55 } from '../core/codecs.ts';
import { bytesToHex, hexToBytes, keccak256 } from '../util/codecs.ts';
import { cursorDecode, cursorEncode, decStr, nativeRef, notFound, qty, tokenRef } from './shared.ts';
const SEL_OWNER = '8da5cb5b'; // owner()
const SEL_GET_OWNER = '893d20e8'; // getOwner()
const SEL_PAUSED = '5c975abb'; // paused()

const SEL = { balanceOf: '0x70a08231', decimals: '0x313ce567', symbol: '0x95d89b41', name: '0x06fdde03', totalSupply: '0x18160ddd', ownerOf: '0x6352211e', tokenURI: '0xc87b56dd', uri: '0x0e89341c', supportsInterface: '0x01ffc9a7' };
const TOPIC = {
  Transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  Approval: '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925',
  TransferSingle: '0xc3d58168c5ae7397731d063d5bbf3d657854427343f4c083240f7aacaa2d0f62',
  TransferBatch: '0x4a39dc06d4c0dbc64b70af90fd698a233a518aa5d07e595d983b8c0526c8f7fb',
};
const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const TX_TYPES: Record<string, string> = { '0x0': 'legacy', '0x1': 'access-list', '0x2': 'eip1559', '0x3': 'blob', '0x4': 'set-code', '0x7e': 'op-deposit' };

const pad32 = (hexNo0x: string): string => hexNo0x.toLowerCase().padStart(64, '0');
const addrArg = (a: string): string => pad32(a.replace(/^0x/i, ''));
const toHexQty = (n: bigint): string => '0x' + n.toString(16);
const topicToAddr = (t: string): string => eip55('0x' + t.slice(-40));

export interface EvmOptions {
  /** Janela máxima de blocos por eth_getLogs (limites variam por provedor). Padrão 2000. */
  maxLogRange?: number;
  /** Provedor opcional de histórico compatível com a API do Etherscan (v2: parâmetro chainid). */
  historyProvider?: { kind: 'etherscan'; endpoints: { url: string; headers?: Record<string, string> }[]; apiKey?: string };
}

export class EvmAdapter implements ChainAdapter {
  readonly descriptor: NetworkDescriptor;
  readonly capabilities;
  /** 'live': validado contra nós REAIS da mainnet em 2026-12-22 (scripts/smoke-live.ts; evidência em docs/VERIFICACAO_AO_VIVO.md). */
  readonly verification = 'live' as const;
  private readonly rpc: JsonRpcClient;
  private readonly maxRange: number;
  private readonly hist: { pool: EndpointPool; apiKey: string | undefined } | null;

  constructor(d: NetworkDescriptor, ctx: AdapterContext) {
    this.descriptor = d;
    this.rpc = new JsonRpcClient(ctx.pool);
    const o = ctx.options as EvmOptions;
    this.maxRange = Math.max(1, Math.min(o.maxLogRange ?? 2000, 100_000));
    this.hist = o.historyProvider ? { pool: ctx.makePool(o.historyProvider.endpoints), apiKey: o.historyProvider.apiKey } : null;
    const rollup = d.params.rollup === true;
    const hist = this.hist
      ? P('via external Etherscan-compatible indexer: normal transactions only (no token/internal transfers); completeness depends on that provider')
      : U('standard JSON-RPC cannot list an address\'s past transactions', 'an indexer: configure options.historyProvider (Etherscan-compatible)');
    const tx = S;
    this.capabilities = matrix({
      block: S, transaction: tx, wallet: S, balance: S,
      tokenBalances: P('ERC-20 balance of explicitly listed tokens only; discovering all tokens of a wallet needs an indexer', 'an indexer or an explicit token list'),
      token: P('ERC-20 only (symbol/name/decimals/supply via eth_call); non-standard tokens may lack fields'),
      contract: P('on-chain probing only (code, ERC-165/721/1155, ERC-20 shape, EIP-1967/1167 proxies); verified source/ABI is not available', 'a block-explorer API for source/ABI'),
      transfers: P('ERC-20/721/1155 events and top-level native value; internal (trace) transfers are not included; by-address queries scan a bounded block window', 'a tracing/indexer API for internal transfers'),
      nft: P('single-item lookup by collection + tokenId (ERC-721/1155); listing a wallet\'s NFTs needs an indexer', 'an NFT indexer'),
      events: S,
      fees: rollup ? P('L2 execution gas price only; the L1 data fee is not estimated') : S,
      history: hist,
      monitoring: monitoringFrom(tx, hist),
    });
  }

  // ───────────── base ─────────────
  async verifyNetwork(): Promise<NetworkIdentityCheck> {
    const expected = this.descriptor.identity?.value ?? null;
    const actual = BigInt(String(await this.rpc.call<string>('eth_chainId'))).toString();
    return { ok: expected === null || expected === actual, expected, actual };
  }
  async getLatestBlockNumber(): Promise<string> {
    return qty(await this.rpc.call('eth_blockNumber')).toString();
  }

  private async call(to: string, data: string): Promise<string | null> {
    try {
      const r = await this.rpc.call<string>('eth_call', [{ to, data }, 'latest']);
      return typeof r === 'string' && r !== '0x' ? r : null;
    } catch (e) {
      if (e instanceof RpcError) return null; // revert / método inexistente: "não implementa"
      throw e;
    }
  }
  private async head(): Promise<bigint> {
    return qty(await this.rpc.call('eth_blockNumber'));
  }
  private async finalizedHead(): Promise<bigint | null> {
    const f = this.descriptor.finality;
    if (f.finalizedTag) {
      try {
        const b = strictObj(await this.rpc.call('eth_getBlockByNumber', ['finalized', false]));
        if (b.number) return qty(b.number);
      } catch (e) {
        if (!(e instanceof RpcError)) throw e; // nó sem a tag: cai no fallback por confirmações
      }
    }
    if (f.recommendedConfirmations === null) return null;
    return (await this.head()) - BigInt(f.recommendedConfirmations - 1);
  }
  private finalityOf(num: bigint | null, fin: bigint | null): Finality {
    if (num === null) return 'pending';
    if (fin === null) return 'unknown';
    return num <= fin ? 'finalized' : 'unconfirmed';
  }

  // ───────────── blocos ─────────────
  async getBlock(ref: BlockRef): Promise<Block> {
    let raw: unknown;
    if (typeof ref === 'string') raw = await this.rpc.call('eth_getBlockByNumber', [ref, false]);
    else if ('number' in ref) raw = await this.rpc.call('eth_getBlockByNumber', [toHexQty(BigInt(ref.number)), false]);
    else raw = await this.rpc.call('eth_getBlockByHash', [ref.hash, false]);
    if (raw === null || raw === undefined) {
      if (ref === 'finalized') throw new ChainIntelError('upstream_error', 'node does not expose a finalized block', { network: this.descriptor.networkId });
      throw notFound(this.descriptor, 'block');
    }
    const b = strictObj(raw, 'block');
    const num = b.number ? qty(b.number) : null;
    const fin = ref === 'finalized' ? num : await this.finalizedHead().catch(() => null);
    const txs = asArr(b.transactions).map((t) => (typeof t === 'string' ? t : (str(asObj(t).hash) ?? '')));
    return {
      network: this.descriptor.networkId, number: num?.toString() ?? null, hash: str(b.hash), parentHash: str(b.parentHash), timestamp: b.timestamp ? tsFromSeconds(qty(b.timestamp)) : null,
      transactionCount: txs.length, transactionHashes: txs, finality: ref === 'finalized' ? 'finalized' : this.finalityOf(num, fin), native: raw,
    };
  }
  private async blockTime(numberHex: string): Promise<{ ts: ReturnType<typeof tsFromSeconds>; hash: string | null }> {
    const b = strictObj(await this.rpc.call('eth_getBlockByNumber', [numberHex, false]));
    return { ts: b.timestamp ? tsFromSeconds(qty(b.timestamp)) : null, hash: str(b.hash) };
  }

  // ───────────── transações ─────────────
  async getTransaction(hash: string): Promise<Transaction> {
    const [txRaw, rcRaw] = await Promise.all([this.rpc.call('eth_getTransactionByHash', [hash]), this.rpc.call('eth_getTransactionReceipt', [hash])]);
    if (!txRaw) throw notFound(this.descriptor, 'transaction');
    const t = asObj(txRaw);
    const rc = rcRaw ? asObj(rcRaw) : null;
    const mined = t.blockNumber !== null && t.blockNumber !== undefined;
    const num = mined ? qty(t.blockNumber) : null;
    let status: TxStatus = 'pending';
    let nativeStatus: string | null = null;
    if (mined) {
      nativeStatus = rc ? str(rc.status) : null;
      status = rc ? (nativeStatus === '0x1' ? 'success' : nativeStatus === '0x0' ? 'failed' : 'unknown') : 'unknown';
    }
    let fee = null;
    if (rc && rc.gasUsed && rc.effectiveGasPrice) {
      let wei = qty(rc.gasUsed) * qty(rc.effectiveGasPrice);
      if (rc.l1Fee) wei += qty(rc.l1Fee); // OP Stack: taxa de dados L1 informada no recibo
      fee = amountFromRaw(wei, 18);
    }
    const when = mined ? await this.blockTime(str(t.blockNumber)!) : { ts: null, hash: null };
    const fin = mined ? await this.finalizedHead().catch(() => null) : null;
    return {
      network: this.descriptor.networkId, hash: str(t.hash) ?? hash, status, nativeStatus, finality: this.finalityOf(num, fin),
      block: mined ? { number: num!.toString(), hash: str(t.blockHash) ?? when.hash } : null, index: mined ? toInt(qty(t.transactionIndex).toString()) : null,
      timestamp: when.ts, from: t.from ? eip55(str(t.from)!) : null, to: t.to ? eip55(str(t.to)!) : null, value: amountFromRaw(qty(t.value ?? '0x0'), 18), fee,
      kind: TX_TYPES[str(t.type) ?? '0x0'] ?? `type:${str(t.type)}`, native: { transaction: txRaw, receipt: rcRaw },
    };
  }

  // ───────────── carteira / saldos ─────────────
  async getWallet(address: string): Promise<Wallet> {
    const [bal, nonce, code] = await Promise.all([this.rpc.call('eth_getBalance', [address, 'latest']), this.rpc.call('eth_getTransactionCount', [address, 'latest']), this.rpc.call<string>('eth_getCode', [address, 'latest'])]);
    const b = qty(bal);
    const n = qty(nonce);
    const isContract = typeof code === 'string' && code !== '0x';
    return {
      network: this.descriptor.networkId, address, exists: b > 0n || n > 0n || isContract, isContract, nativeBalance: amountFromRaw(b, 18), sequence: n.toString(),
      native: { balance: bal, nonce, code: isContract ? `${(code.length - 2) / 2} bytes` : '0x' },
    };
  }

  private async tokenMeta(token: string): Promise<{ decimals: number | null; symbol: string | null; name: string | null }> {
    const [d, s, n] = await Promise.all([this.call(token, SEL.decimals), this.call(token, SEL.symbol), this.call(token, SEL.name)]);
    const dec = d && /^0x[0-9a-f]{64}$/i.test(d) ? Number(BigInt(d)) : null;
    return { decimals: dec !== null && dec <= 77 ? dec : null, symbol: decodeAbiString(s), name: decodeAbiString(n) };
  }

  async getBalance(address: string, asset: AssetQuery = {}): Promise<Balance> {
    const net = this.descriptor.networkId;
    if (!asset.token) {
      const raw = await this.rpc.call('eth_getBalance', [address, 'latest']);
      return { network: net, address, asset: nativeRef(this.descriptor), amount: amountFromRaw(qty(raw), 18), atBlock: null, native: raw };
    }
    const r = await this.call(asset.token, SEL.balanceOf + addrArg(address));
    if (!r || !/^0x[0-9a-f]{64}$/i.test(r)) throw new ChainIntelError('invalid_input', `${asset.token} does not implement ERC-20 balanceOf`, { network: net });
    const meta = await this.tokenMeta(asset.token);
    return { network: net, address, asset: tokenRef(asset.token, 'erc20', meta.symbol, meta.decimals), amount: amountFromRaw(BigInt(r), meta.decimals), atBlock: null, native: r };
  }

  async getTokenBalances(address: string, o: PageQuery & { tokens?: string[] }): Promise<Page<Balance>> {
    if (!o.tokens || o.tokens.length === 0) throw new ChainIntelError('unsupported_feature', 'discovering all tokens of a wallet needs an indexer; standard JSON-RPC only reads the balance of explicitly listed tokens (tokens: [...])', { network: this.descriptor.networkId });
    const items: Balance[] = [];
    const warnings: string[] = [];
    for (const t of o.tokens) {
      try {
        items.push(await this.getBalance(address, { token: t }));
      } catch (e) {
        if (e instanceof ChainIntelError && e.code === 'invalid_input') warnings.push(`${t}: not an ERC-20 token`);
        else throw e;
      }
    }
    return { items, nextCursor: null, warnings };
  }

  async getToken(id: string): Promise<Token> {
    const [meta, supply] = await Promise.all([this.tokenMeta(id), this.call(id, SEL.totalSupply)]);
    if (supply === null && meta.decimals === null && meta.symbol === null) throw notFound(this.descriptor, 'ERC-20 token');
    return {
      network: this.descriptor.networkId, id, standard: 'erc20', symbol: meta.symbol, name: meta.name, decimals: meta.decimals,
      totalSupply: supply && /^0x[0-9a-f]{64}$/i.test(supply) ? amountFromRaw(BigInt(supply), meta.decimals) : null, native: { totalSupply: supply },
    };
  }

  // ───────────── contratos ─────────────
  async getContract(address: string): Promise<Contract> {
    const code = await this.rpc.call<string>('eth_getCode', [address, 'latest']);
    const net = this.descriptor.networkId;
    if (typeof code !== 'string' || code === '0x') {
      return { network: net, address, kind: 'externally-owned-account', isContract: false, codeSize: 0, codeHash: null, standards: [], implementation: null, native: { code: '0x' } };
    }
    const bytes = hexToBytes(code);
    const standards: string[] = [];
    let implementation: string | null = null;
    const m1167 = /^363d3d373d3d3d363d73([0-9a-f]{40})5af43d82803e903d91602b57fd5bf3$/i.exec(code.replace(/^0x/, ''));
    if (m1167) {
      standards.push('eip1167-minimal-proxy');
      implementation = eip55('0x' + m1167[1]!);
    }
    try {
      const slot = await this.rpc.call<string>('eth_getStorageAt', [address, EIP1967_IMPL_SLOT, 'latest']);
      if (typeof slot === 'string' && /^0x0*[0-9a-f]{1,40}$/i.test(slot.replace(/^0x0{24}/, '0x')) && BigInt(slot) !== 0n && BigInt(slot) < 1n << 160n) {
        standards.push('eip1967-proxy');
        implementation = eip55('0x' + slot.slice(-40));
      }
    } catch (e) {
      if (!(e instanceof RpcError)) throw e;
    }
    const iface = async (id: string): Promise<boolean> => {
      const r = await this.call(address, SEL.supportsInterface + id.replace(/^0x/, '') + '0'.repeat(56));
      return !!r && BigInt(r) === 1n;
    };
    if (await iface('0x01ffc9a7')) {
      standards.push('erc165');
      if (await iface('0x80ac58cd')) standards.push('erc721');
      if (await iface('0xd9b67a26')) standards.push('erc1155');
    }
    if (!standards.includes('erc721') && !standards.includes('erc1155')) {
      const [dec, sup] = await Promise.all([this.call(address, SEL.decimals), this.call(address, SEL.totalSupply)]);
      if (dec && sup) standards.push('erc20');
    }
    // Para análise de permissões: bytecode (até 64 KiB) e estado de owner()/paused(), consultados só se o seletor existir no código.
    const probes: Record<string, string | boolean | null> = {};
    if (bytes.length <= 65_536) {
      const has = (sel: string): boolean => code.toLowerCase().includes('63' + sel);
      const addrOf = (r: string | null): string | null => (r && /^0x[0-9a-f]{64}$/i.test(r) ? eip55('0x' + r.slice(-40)) : null);
      if (has(SEL_OWNER)) probes.owner = addrOf(await this.call(address, '0x' + SEL_OWNER));
      if (has(SEL_GET_OWNER)) probes.getOwner = addrOf(await this.call(address, '0x' + SEL_GET_OWNER));
      if (has(SEL_PAUSED)) { const r = await this.call(address, '0x' + SEL_PAUSED); probes.paused = r && /^0x[0-9a-f]{64}$/i.test(r) ? BigInt(r) === 1n : null; }
    }
    return { network: net, address, kind: 'contract', isContract: true, codeSize: bytes.length, codeHash: '0x' + bytesToHex(keccak256(bytes)), standards, implementation, native: { codeBytes: bytes.length, ...(bytes.length <= 65_536 ? { bytecode: code, probes } : {}) } };
  }

  // ───────────── transferências ─────────────
  private async decimalsMemo(memo: Map<string, number | null>, token: string): Promise<number | null> {
    if (!memo.has(token)) {
      const r = await this.call(token, SEL.decimals);
      memo.set(token, r && /^0x[0-9a-f]{64}$/i.test(r) && BigInt(r) <= 77n ? Number(BigInt(r)) : null);
    }
    return memo.get(token) ?? null;
  }

  private async decodeTransferLogs(logs: any[], memo: Map<string, number | null>, times: Map<string, ReturnType<typeof tsFromSeconds>>): Promise<Transfer[]> {
    const out: Transfer[] = [];
    const net = this.descriptor.networkId;
    for (const l of logs) {
      const topics = asArr(l.topics).map(String);
      const t0 = topics[0]?.toLowerCase();
      const token = eip55(String(l.address));
      const data = String(l.data ?? '0x');
      const blockNumber = l.blockNumber ? qty(l.blockNumber).toString() : null;
      const block = { number: blockNumber, hash: str(l.blockHash) };
      let ts = null;
      if (l.blockNumber) {
        if (!times.has(String(l.blockNumber)) && times.size < 50) times.set(String(l.blockNumber), (await this.blockTime(String(l.blockNumber))).ts);
        ts = times.get(String(l.blockNumber)) ?? null;
      }
      const base = { network: net, txHash: String(l.transactionHash), kind: 'transfer' as const, block, timestamp: ts, native: l };
      const logIndex = l.logIndex ? qty(l.logIndex).toString() : '0';
      if (t0 === TOPIC.Transfer && topics.length === 3 && /^0x[0-9a-f]{64}$/i.test(data)) {
        const dec = await this.decimalsMemo(memo, token);
        out.push({ ...base, index: logIndex, from: topicToAddr(topics[1]!), to: topicToAddr(topics[2]!), asset: tokenRef(token, 'erc20', null, dec), amount: amountFromRaw(BigInt(data), dec) });
      } else if (t0 === TOPIC.Transfer && topics.length === 4) {
        out.push({ ...base, index: logIndex, from: topicToAddr(topics[1]!), to: topicToAddr(topics[2]!), asset: { kind: 'nft', id: token, symbol: null, decimals: 0, standard: 'erc721' }, amount: amountFromRaw(1, 0), tokenId: BigInt(topics[3]!).toString() });
      } else if (t0 === TOPIC.TransferSingle && topics.length === 4 && data.length === 2 + 128) {
        out.push({
          ...base, index: logIndex, from: topicToAddr(topics[2]!), to: topicToAddr(topics[3]!), asset: { kind: 'nft', id: token, symbol: null, decimals: null, standard: 'erc1155' },
          amount: amountFromRaw(BigInt('0x' + data.slice(2 + 64)), null), tokenId: BigInt('0x' + data.slice(2, 2 + 64)).toString(),
        });
      } else if (t0 === TOPIC.TransferBatch && topics.length === 4) {
        const b = decodeUintArrays(data);
        if (b && b[0]!.length === b[1]!.length) {
          b[0]!.forEach((id, i) =>
            out.push({
              ...base, index: `${logIndex}.${i}`, from: topicToAddr(topics[2]!), to: topicToAddr(topics[3]!), asset: { kind: 'nft', id: token, symbol: null, decimals: null, standard: 'erc1155' },
              amount: amountFromRaw(b[1]![i]!, null), tokenId: id.toString(),
            }),
          );
        }
      }
    }
    return out;
  }

  private rangeFrom(q: { fromBlock?: string | undefined; toBlock?: string | undefined; cursor?: string | undefined }): Promise<{ from: bigint; to: bigint; capped: boolean; fullTo: bigint }> {
    return (async () => {
      const cur = cursorDecode(q.cursor);
      const head = await this.head();
      const fullTo = cur?.to !== undefined ? BigInt(cur.to) : q.toBlock !== undefined ? BigInt(q.toBlock) : head;
      let from = cur?.from !== undefined ? BigInt(cur.from) : q.fromBlock !== undefined ? BigInt(q.fromBlock) : fullTo - BigInt(this.maxRange) + 1n;
      if (from < 0n) from = 0n;
      if (from > fullTo) throw new ChainIntelError('invalid_input', 'fromBlock is after toBlock', { network: this.descriptor.networkId });
      const to = from + BigInt(this.maxRange) - 1n < fullTo ? from + BigInt(this.maxRange) - 1n : fullTo;
      return { from, to, capped: to < fullTo, fullTo };
    })();
  }

  async getTransfers(q: TransferQuery): Promise<Page<Transfer>> {
    const net = this.descriptor.networkId;
    const memo = new Map<string, number | null>();
    const times = new Map<string, ReturnType<typeof tsFromSeconds>>();
    const warnings = ['internal (trace) transfers are not included', 'ERC-20/721/1155 events are decoded from logs; native transfers are top-level tx values only'];
    if (q.txHash) {
      const [txRaw, rcRaw] = await Promise.all([this.rpc.call('eth_getTransactionByHash', [q.txHash]), this.rpc.call('eth_getTransactionReceipt', [q.txHash])]);
      if (!txRaw) throw notFound(this.descriptor, 'transaction');
      const t = asObj(txRaw);
      const items: Transfer[] = [];
      const val = t.value ? qty(t.value) : 0n;
      const rcStatus = rcRaw ? str(asObj(rcRaw).status) : null;
      if (val > 0n && t.to && rcStatus !== '0x0') {
        items.push({
          network: net, txHash: q.txHash, index: 'tx', kind: 'transfer', from: eip55(str(t.from)!), to: eip55(str(t.to)!), asset: nativeRef(this.descriptor), amount: amountFromRaw(val, 18),
          block: t.blockNumber ? { number: qty(t.blockNumber).toString(), hash: str(t.blockHash) } : null,
          timestamp: t.blockNumber ? (await this.blockTime(str(t.blockNumber)!)).ts : null, native: txRaw,
        });
      }
      if (rcRaw && rcStatus !== '0x0') items.push(...(await this.decodeTransferLogs(asArr(asObj(rcRaw).logs), memo, times)));
      return { items, nextCursor: null, warnings };
    }
    const r = await this.rangeFrom(q);
    let logs: any[] = [];
    if (q.address) {
      const a = '0x' + addrArg(q.address);
      const filt = (topics: (string | null)[]) => ({ fromBlock: toHexQty(r.from), toBlock: toHexQty(r.to), topics, ...(q.asset ? { address: q.asset } : {}) });
      const [out, inc] = await Promise.all([this.rpc.call<any[]>('eth_getLogs', [filt([TOPIC.Transfer, a])]), this.rpc.call<any[]>('eth_getLogs', [filt([TOPIC.Transfer, null, a])])]);
      const seen = new Set<string>();
      for (const l of [...asArr(out), ...asArr(inc)]) {
        const k = `${l.transactionHash}:${l.logIndex}`;
        if (!seen.has(k)) {
          seen.add(k);
          logs.push(l);
        }
      }
      logs.sort((x, y) => Number(qty(x.blockNumber) - qty(y.blockNumber)) || Number(qty(x.logIndex) - qty(y.logIndex)));
      warnings.push(`scanned blocks ${r.from}..${r.to}${r.capped ? ' (window capped by maxLogRange; follow nextCursor to continue)' : ''}`);
    } else if (q.blockNumber) {
      logs = asArr(await this.rpc.call('eth_getLogs', [{ fromBlock: toHexQty(BigInt(q.blockNumber)), toBlock: toHexQty(BigInt(q.blockNumber)), topics: [TOPIC.Transfer], ...(q.asset ? { address: q.asset } : {}) }]));
    } else if (q.asset) {
      // Transferências de UM token (sem endereço): eventos Transfer emitidos pelo contrato, mais recentes primeiro.
      // Tokens muito ativos estouram o limite de resultados/tamanho dos provedores numa janela grande: sem intervalo
      // explícito, a janela encolhe (a partir do topo) até o nó aceitar. O intervalo realmente lido vai em warnings.
      const explicit = q.cursor !== undefined || q.fromBlock !== undefined || q.toBlock !== undefined;
      const spans = explicit ? [r.to - r.from + 1n] : [...new Set([BigInt(this.maxRange), 256n, 32n, 4n].filter((s) => s <= BigInt(this.maxRange)))];
      let from = r.from;
      let lastErr: unknown = null;
      let got = false;
      for (const span of spans) {
        from = explicit ? r.from : (r.to - span + 1n > 0n ? r.to - span + 1n : 0n);
        try {
          logs = asArr(await this.rpc.call('eth_getLogs', [{ fromBlock: toHexQty(from), toBlock: toHexQty(r.to), topics: [TOPIC.Transfer], address: q.asset }]));
          got = true;
          break;
        } catch (e) {
          lastErr = e;
          // Erro de aplicação do nó (RpcError: limite de resultados/faixa) ou falha de upstream → tenta janela menor; erro de entrada não.
          if (!(e instanceof RpcError) && !(e instanceof ChainIntelError && e.code !== 'invalid_input' && e.code !== 'invalid_address')) throw e;
        }
      }
      if (!got) throw lastErr;
      logs.sort((x, y) => Number(qty(y.blockNumber) - qty(x.blockNumber)) || Number(qty(y.logIndex) - qty(x.logIndex)));
      warnings.push(`scanned blocks ${from}..${r.to} (most recent first)`);
      const items = await this.decodeTransferLogs(logs.slice(0, clampLimit(q.limit, 100, 200)), memo, times);
      return { items, nextCursor: explicit && r.capped ? cursorEncode({ from: (r.to + 1n).toString(), to: r.fullTo.toString() }) : null, warnings };
    } else throw new ChainIntelError('invalid_input', 'provide txHash, address, asset or blockNumber', { network: net });
    const items = (await this.decodeTransferLogs(logs.slice(0, clampLimit(q.limit, 100, 200)), memo, times));
    return { items, nextCursor: q.address && r.capped ? cursorEncode({ from: (r.to + 1n).toString(), to: r.fullTo.toString() }) : null, warnings };
  }

  // ───────────── NFTs ─────────────
  async getNft(collection: string, tokenId: string): Promise<Nft> {
    const idArg = pad32(BigInt(tokenId).toString(16));
    const owner = await this.call(collection, SEL.ownerOf + idArg);
    const net = this.descriptor.networkId;
    if (owner && /^0x[0-9a-f]{64}$/i.test(owner)) {
      const uri = decodeAbiString(await this.call(collection, SEL.tokenURI + idArg));
      return { network: net, collection, tokenId, standard: 'erc721', owner: eip55('0x' + owner.slice(-40)), uri, balance: null, native: { owner, uri } };
    }
    const uri1155 = decodeAbiString(await this.call(collection, SEL.uri + idArg));
    if (uri1155 !== null) return { network: net, collection, tokenId, standard: 'erc1155', owner: null, uri: uri1155, balance: null, native: { uri: uri1155 } };
    throw notFound(this.descriptor, 'NFT');
  }

  // ───────────── eventos ─────────────
  private toEvent(l: any, ts: ReturnType<typeof tsFromSeconds>): ChainEvent {
    const topics = asArr(l.topics).map(String);
    const data = String(l.data ?? '0x');
    let name: string | null = null;
    let fields: Record<string, unknown> = { topics, data };
    const t0 = topics[0]?.toLowerCase();
    if (t0 === TOPIC.Transfer && topics.length === 3 && /^0x[0-9a-f]{64}$/i.test(data)) {
      name = 'Transfer';
      fields = { from: topicToAddr(topics[1]!), to: topicToAddr(topics[2]!), value: BigInt(data).toString() };
    } else if (t0 === TOPIC.Transfer && topics.length === 4) {
      name = 'Transfer';
      fields = { from: topicToAddr(topics[1]!), to: topicToAddr(topics[2]!), tokenId: BigInt(topics[3]!).toString() };
    } else if (t0 === TOPIC.Approval && topics.length === 3 && /^0x[0-9a-f]{64}$/i.test(data)) {
      name = 'Approval';
      fields = { owner: topicToAddr(topics[1]!), spender: topicToAddr(topics[2]!), value: BigInt(data).toString() };
    }
    return {
      network: this.descriptor.networkId, txHash: str(l.transactionHash), index: l.logIndex ? qty(l.logIndex).toString() : '0', emitter: l.address ? eip55(String(l.address)) : null, name, fields,
      block: l.blockNumber ? { number: qty(l.blockNumber).toString(), hash: str(l.blockHash) } : null, timestamp: ts, native: l,
    };
  }
  async getEvents(q: EventQuery): Promise<Page<ChainEvent>> {
    const times = new Map<string, ReturnType<typeof tsFromSeconds>>();
    const stamp = async (l: any) => {
      if (!l.blockNumber) return null;
      const k = String(l.blockNumber);
      if (!times.has(k) && times.size < 50) times.set(k, (await this.blockTime(k)).ts);
      return times.get(k) ?? null;
    };
    let logs: any[];
    let nextCursor: string | null = null;
    const warnings: string[] = [];
    if (q.txHash) {
      const rc = await this.rpc.call('eth_getTransactionReceipt', [q.txHash]);
      if (!rc) throw notFound(this.descriptor, 'transaction receipt');
      logs = asArr(asObj(rc).logs);
    } else {
      const bn = q.blockNumber;
      const r = bn ? { from: BigInt(bn), to: BigInt(bn), capped: false, fullTo: BigInt(bn) } : await this.rangeFrom(q);
      const topics = q.native?.topics;
      logs = asArr(await this.rpc.call('eth_getLogs', [{ fromBlock: toHexQty(r.from), toBlock: toHexQty(r.to), ...(q.emitter ? { address: q.emitter } : {}), ...(Array.isArray(topics) ? { topics } : {}) }]));
      warnings.push(`scanned blocks ${r.from}..${r.to}`);
      if (r.capped) nextCursor = cursorEncode({ from: (r.to + 1n).toString(), to: r.fullTo.toString() });
    }
    const items: ChainEvent[] = [];
    for (const l of logs.slice(0, clampLimit(q.limit, 100, 200))) items.push(this.toEvent(l, await stamp(l)));
    return { items, nextCursor, warnings };
  }

  // ───────────── taxas ─────────────
  async getFees(): Promise<FeeEstimate> {
    const net = this.descriptor.networkId;
    const gasPrice = qty(await this.rpc.call('eth_gasPrice'));
    const wei = (n: bigint) => amountFromRaw(n, 18);
    try {
      const fh = strictObj(await this.rpc.call('eth_feeHistory', [10, 'latest', [10, 50, 90]]));
      const bases = asArr(fh.baseFeePerGas).map((x) => qty(x));
      const rewards = asArr(fh.reward).map((r) => asArr(r).map((x) => qty(x)));
      if (bases.length === 0 || rewards.length === 0 || rewards.some((r) => r.length !== 3)) throw new RpcError('empty fee history', null);
      const nextBase = bases[bases.length - 1]!;
      const avg = (i: number) => rewards.reduce((s, r) => s + r[i]!, 0n) / BigInt(rewards.length);
      return {
        network: net, model: 'eip1559', asOf: fh.oldestBlock ? (qty(fh.oldestBlock) + BigInt(rewards.length) - 1n).toString() : null,
        tiers: [
          { label: 'slow', price: wei(nextBase + avg(0)), unit: 'gas' }, { label: 'standard', price: wei(nextBase + avg(1)), unit: 'gas' }, { label: 'fast', price: wei(nextBase + avg(2)), unit: 'gas' },
        ],
        parameters: { nextBaseFeePerGas: wei(nextBase), gasPrice: wei(gasPrice), ...(this.descriptor.params.rollup ? { note: 'L2 execution price only; L1 data fee not included' } : {}) },
        native: fh,
      };
    } catch (e) {
      if (!(e instanceof RpcError)) throw e;
      return { network: net, model: 'legacy-gas-price', asOf: null, tiers: [{ label: 'standard', price: wei(gasPrice), unit: 'gas' }], parameters: {}, native: { gasPrice: toHexQty(gasPrice) } };
    }
  }

  // ───────────── histórico (provedor externo opcional) ─────────────
  async getHistory(address: string, q: PageQuery): Promise<Page<TransactionSummary>> {
    if (!this.hist) throw new ChainIntelError('unsupported_feature', 'no history provider configured', { network: this.descriptor.networkId });
    const limit = clampLimit(q.limit, 25, 100);
    const page = q.cursor ? Number(cursorDecode(q.cursor)?.page ?? 1) : 1;
    const query: Record<string, string | number | undefined> = { chainid: String(this.descriptor.params.chainId), module: 'account', action: 'txlist', address, page, offset: limit, sort: 'desc', startblock: 0, endblock: 99999999999, apikey: this.hist.apiKey };
    const { status, json } = await this.hist.pool.json('GET', '/api', { query });
    const o = asObj(json);
    if (status >= 400) throw new ChainIntelError('upstream_error', `history provider returned ${status}`, { network: this.descriptor.networkId });
    const result = o.result;
    if (!Array.isArray(result)) {
      if (str(o.message) === 'No transactions found') return { items: [], nextCursor: null, warnings: ['indexer-backed history'] };
      throw new ChainIntelError('upstream_error', `history provider error: ${String(str(result) ?? str(o.message) ?? 'unknown').slice(0, 120)}`, { network: this.descriptor.networkId });
    }
    const items: TransactionSummary[] = result.map((r: any) => ({
      network: this.descriptor.networkId, hash: String(r.hash), status: r.isError === '1' || r.txreceipt_status === '0' ? 'failed' : r.txreceipt_status === '1' || r.isError === '0' ? 'success' : 'unknown',
      block: { number: str(r.blockNumber), hash: str(r.blockHash) }, timestamp: r.timeStamp ? tsFromSeconds(String(r.timeStamp)) : null, cursor: null, native: r,
    }));
    return { items, nextCursor: items.length === limit ? cursorEncode({ page: page + 1 }) : null, warnings: ['indexer-backed history: normal transactions only; no token or internal transfers'] };
  }
}

export function decodeAbiString(hex: string | null): string | null {
  if (!hex || hex === '0x') return null;
  const b = hexToBytes(hex);
  if (b.length === 32) {
    const end = b.indexOf(0);
    const s = b.subarray(0, end < 0 ? 32 : end).toString('utf8');
    return /^[\x20-\x7e -￿]+$/.test(s) ? s : null; // bytes32 (ex.: MKR)
  }
  if (b.length < 64) return null;
  const off = Number(b.readBigUInt64BE(24));
  if (off + 32 > b.length) return null;
  const len = Number(b.readBigUInt64BE(off + 24));
  if (off + 32 + len > b.length || len > 4096) return null;
  return b.subarray(off + 32, off + 32 + len).toString('utf8');
}

/** (uint256[] ids, uint256[] values) de TransferBatch. */
function decodeUintArrays(data: string): [bigint[], bigint[]] | null {
  try {
    const b = hexToBytes(data);
    const word = (i: number) => BigInt('0x' + b.subarray(i, i + 32).toString('hex'));
    const read = (offPos: number): bigint[] => {
      const off = Number(word(offPos));
      const n = Number(word(off));
      if (n > 1000 || off + 32 + n * 32 > b.length) throw new RangeError('bad array');
      return Array.from({ length: n }, (_, i) => word(off + 32 + i * 32));
    };
    return [read(0), read(32)];
  } catch {
    return null;
  }
}
