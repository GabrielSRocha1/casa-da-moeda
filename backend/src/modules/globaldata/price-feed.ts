import { Connection, Keypair, PublicKey, Transaction, type TransactionInstruction } from '@solana/web3.js';
import bs58 from 'bs58';
import type { Logger } from '../../shared/logger.js';
import { compute, deriveAddresses, percent, units, type ChainRead, type RawAccount } from './core.js';
import { decodeFeed, effectiveFeedStatus, feedAddress, updateInstruction, type PriceFeed } from './feed.js';

/** Acesso à rede usado pelo leitor/atualizador do feed. Trocável em teste. */
export interface FeedChain {
  /** Lê as contas num único slot. */
  read(addresses: string[]): Promise<{ slot: number; accounts: (RawAccount | null)[] }>;
  /** Envia a instrução `update` (assinada pela carteira que só paga taxa). Ausente = sem atualizador. */
  send?(ix: TransactionInstruction): Promise<string>;
  payer?: string;
}

export class RpcFeedChain implements FeedChain {
  private readonly conn: Connection;
  private readonly keypair: Keypair | null;
  readonly payer?: string;
  send?: (ix: TransactionInstruction) => Promise<string>;
  /** `updaterSecretKey`: chave base58 de uma carteira que SÓ paga taxa (não é autoridade de nada). */
  constructor(rpcUrl: string, updaterSecretKey?: string) {
    this.conn = new Connection(rpcUrl, 'finalized');
    this.keypair = updaterSecretKey ? Keypair.fromSecretKey(bs58.decode(updaterSecretKey)) : null;
    if (this.keypair) {
      const kp = this.keypair;
      this.payer = kp.publicKey.toBase58();
      this.send = async (ix) => {
        const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash('confirmed');
        const tx = new Transaction({ feePayer: kp.publicKey, blockhash, lastValidBlockHeight }).add(ix);
        tx.sign(kp);
        const sig = await this.conn.sendRawTransaction(tx.serialize());
        const r = await this.conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, 'confirmed');
        if (r.value.err) throw new Error('update_rejected');
        return sig;
      };
    }
  }
  async read(addresses: string[]): Promise<{ slot: number; accounts: (RawAccount | null)[] }> {
    const r = await this.conn.getMultipleAccountsInfoAndContext(addresses.map((a) => new PublicKey(a)), 'finalized');
    return { slot: r.context.slot, accounts: r.value.map((a) => (a ? { owner: a.owner.toBase58(), data: new Uint8Array(a.data) } : null)) };
  }
}

export interface FeedView {
  mint: string;
  program: string;
  feedAccount: string;
  registered: boolean;
  /** COVERED … UNAVAILABLE como gravado on-chain, ou STALE quando o feed passou da idade máxima. null se não registrado. */
  status: string | null;
  statusReason: string | null;
  totalSupply: string | null;
  lockedInPool: string | null;
  availableForSale: string | null;
  circulating: string | null;
  reserveUsd: string | null;
  coveragePercent: string | null;
  redemptionValueUsd: string | null;
  slot: number | null;
  updatedAt: string | null;
  maxAgeSlots: number | null;
  ageSlots: number | null;
  stale: boolean | null;
  /** O feed diz o mesmo que as contas do cofre lidas no mesmo slot? null se não registrado ou se o cofre não pôde ser validado. */
  inSyncWithVault: boolean | null;
  checkedAtSlot: number;
}
interface Reading { slot: number; feed: PriceFeed | null; inSync: boolean | null }

export interface PriceFeedOptions {
  priceProgram: string;
  vaultProgram: string;
  cluster: string;
  usdMints?: Record<string, 'USDC' | 'USDT'>;
  chain: FeedChain;
  /** Intervalo mínimo entre duas transações de atualização do mesmo mint. */
  minUpdateIntervalMs?: number;
  cacheMs?: number;
  clock?: () => number;
}

/**
 * Indexador e atualizador do Kiryat Global Price.
 *  - lê a PDA do feed e, no MESMO slot, as contas do cofre, e diz se batem;
 *  - quando não batem (houve compra/venda) ou o feed está perto de vencer, envia `update`.
 * O atualizador não informa valores: a transação só pede ao programa que recalcule.
 */
export class PriceFeedService {
  private readonly cache = new Map<string, { at: number; r: Reading }>();
  private readonly lastSent = new Map<string, number>();
  private readonly now: () => number;
  constructor(private readonly logger: Logger, readonly o: PriceFeedOptions) { this.now = o.clock ?? Date.now; }
  get canUpdate(): boolean { return !!this.o.chain.send && !!this.o.chain.payer; }

  private async read(mint: string, fresh = false): Promise<Reading> {
    const hit = this.cache.get(mint);
    if (!fresh && hit && this.now() - hit.at < (this.o.cacheMs ?? 5_000)) return hit.r;
    const a = deriveAddresses(this.o.vaultProgram, mint), addr = feedAddress(this.o.priceProgram, mint);
    const { slot, accounts } = await this.o.chain.read([addr, a.mint, a.pool, a.tokenVault, a.quoteVault]);
    const feed = decodeFeed(this.o.priceProgram, addr, accounts[0] ?? null);
    let inSync: boolean | null = null;
    if (feed && feed.active) {
      const chain: ChainRead = { slot, mint: accounts[1] ?? null, pool: accounts[2] ?? null, tokenVault: accounts[3] ?? null, quoteVault: accounts[4] ?? null, metadata: null };
      const c = compute(this.o.vaultProgram, mint, chain, { cluster: this.o.cluster, ...(this.o.usdMints ? { usdMints: this.o.usdMints } : {}) });
      // Os dólares oficiais do programa (config on-chain) e os da API podem diferir; por isso a comparação é só dos números crus.
      inSync = c.raw ? feed.totalSupply === c.raw.totalSupply && feed.lockedInPool === c.raw.lockedInPool && feed.circulating === c.raw.circulating && feed.availableForSale === c.raw.availableForSale
        // a reserva só é comparada quando os DOIS lados a tratam como dólar oficial
        && (feed.statusReason === 'RESERVE_NOT_OFFICIAL_USD' || !c.reserveAsset || feed.reserveUsd === c.raw.reserve) : null;
    }
    const r = { slot, feed, inSync };
    this.cache.set(mint, { at: this.now(), r });
    return r;
  }

  async view(mint: string): Promise<FeedView> {
    const { slot, feed, inSync } = await this.read(mint);
    const base = { mint, program: this.o.priceProgram, feedAccount: feedAddress(this.o.priceProgram, mint), checkedAtSlot: slot };
    if (!feed) return { ...base, registered: false, status: null, statusReason: null, totalSupply: null, lockedInPool: null, availableForSale: null, circulating: null, reserveUsd: null, coveragePercent: null, redemptionValueUsd: null, slot: null, updatedAt: null, maxAgeSlots: null, ageSlots: null, stale: null, inSyncWithVault: null };
    const status = effectiveFeedStatus(feed, slot), usable = status !== 'UNAVAILABLE';
    const t = (v: bigint): string | null => (usable ? units(v, feed.tokenDecimals) : null);
    return {
      ...base, registered: true, status, statusReason: status === 'STALE' ? 'DATA_OLDER_THAN_MAX_AGE' : feed.statusReason,
      totalSupply: t(feed.totalSupply), lockedInPool: t(feed.lockedInPool), availableForSale: t(feed.availableForSale), circulating: t(feed.circulating),
      reserveUsd: usable && feed.statusReason !== 'RESERVE_NOT_OFFICIAL_USD' ? units(feed.reserveUsd, feed.reserveDecimals) : null,
      coveragePercent: usable && feed.coverageBps !== null ? percent(feed.coverageBps) : null,
      // 1,00 só com COVERED gravado on-chain e dado dentro da validade
      redemptionValueUsd: status === 'COVERED' && feed.redemptionValueUsdMicros !== null ? units(feed.redemptionValueUsdMicros / 10_000n, 2) : null,
      slot: feed.slot, updatedAt: new Date(feed.updatedAt * 1000).toISOString(), maxAgeSlots: feed.maxAgeSlots, ageSlots: Math.max(0, slot - feed.slot), stale: status === 'STALE', inSyncWithVault: inSync,
    };
  }

  /** Um ciclo do atualizador. Devolve o que foi feito com cada mint. */
  async tick(mints: string[]): Promise<{ mint: string; action: 'updated' | 'in_sync' | 'not_registered' | 'inactive' | 'waiting' | 'no_updater' | 'error'; signature?: string }[]> {
    const out: Awaited<ReturnType<PriceFeedService['tick']>> = [];
    for (const mint of mints) {
      try {
        const { slot, feed, inSync } = await this.read(mint, true);
        if (!feed) { out.push({ mint, action: 'not_registered' }); continue; }
        if (!feed.active) { out.push({ mint, action: 'inactive' }); continue; }
        // atualiza se o cofre mudou, ou se já passou metade da validade (para nunca deixar vencer)
        const due = inSync === false || slot - feed.slot > feed.maxAgeSlots / 2;
        if (!due) { out.push({ mint, action: 'in_sync' }); continue; }
        if (!this.o.chain.send || !this.o.chain.payer) { out.push({ mint, action: 'no_updater' }); continue; }
        const last = this.lastSent.get(mint);
        if (last !== undefined && this.now() - last < (this.o.minUpdateIntervalMs ?? 30_000)) { out.push({ mint, action: 'waiting' }); continue; }
        this.lastSent.set(mint, this.now());
        const signature = await this.o.chain.send(updateInstruction(this.o.priceProgram, this.o.chain.payer, { mint, pool: feed.pool, tokenVault: feed.tokenVault, quoteVault: feed.quoteVault }));
        this.cache.delete(mint);
        this.logger.info({ mint, signature }, 'Kiryat Global Price: feed atualizado');
        out.push({ mint, action: 'updated', signature });
      } catch (err) {
        this.logger.warn({ mint, err: String((err as Error)?.message ?? err).slice(0, 80) }, 'Kiryat Global Price: falha no ciclo do atualizador');
        out.push({ mint, action: 'error' });
      }
    }
    return out;
  }
}
