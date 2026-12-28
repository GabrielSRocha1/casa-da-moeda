import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { UniversalApi } from '../api/universal.ts';
import type { RegistryView } from '../registry/service.ts';
import type { TokenFollower } from '../indexer/follow.ts';
import type { PoolsView } from '../pools/view.ts';
import type { PriceEngine } from '../price/engine.ts';
import type { GlobalPrice } from '../price/global-price.ts';
import type { ExternalProviders } from '../external/providers.ts';
import type { TokenIndexQuery } from '../indexer/token-query.ts';
import { createServer, type Server } from 'node:http';
import { hardenServer } from '../shared/guard.ts';
import { ChainIntelError, isChainError } from '../model/errors.ts';
import { APP_CSS, APP_HTML, APP_JS, I18N_JS, LOGO_SVG, PF_MATH_JS, PORTFOLIO_JS, MK_MATH_JS, MARKET_JS, WALLET_CORE_JS, WALLET_JS, REGISTRY_JS } from './ui.ts';
import { docsHtml } from './docs.ts';
import type { ScanService } from './service.ts';
import type { PortfolioService } from '../portfolio/service.ts';
import type { PortfolioMonitor } from '../portfolio/monitor.ts';
import { MarketService, parsePair } from '../market/service.ts';
import type { MarketMonitor } from '../market/monitor.ts';
import type { Interval } from '../market/types.ts';

export interface ScanRequest { method: string; url: string; headers: Record<string, string | undefined>; ip: string }
export interface ScanResponse { status: number; headers: Record<string, string>; body: string; /** Corpo binário (imagens). Quando presente, é ele que vai na resposta. */ bytes?: Uint8Array }
export interface ScanAppOptions {
  service: ScanService;
  /** Módulo de carteiras/portfólio (leitura de endereços públicos). Sem ele, /portfolio* responde not_configured. */
  portfolio?: PortfolioService;
  /** Monitor opcional de favoritos configurado pelo operador. */
  monitor?: PortfolioMonitor;
  /** Inteligência de mercado (exchanges, agregador, on-chain, referência). Sem ele, /market* responde not_configured. */
  market?: MarketService;
  marketMonitor?: MarketMonitor;
  /** Visão do Kiryat Universal Token Registry (identidade lida do Kiryat Ident + indexação do próprio Scan). */
  registry?: RegistryView;
  /** Índice por token (holders, supply, negociações, pools) mantido por este servidor. Sem ele, /index/tokens* responde not_configured. */
  tokenIndex?: { query: TokenIndexQuery; follower?: TokenFollower };
  /** Descoberta de pools AMM (fontes externas como pista + conferência on-chain). Sem ele, /pools* responde not_configured. */
  pools?: PoolsView;
  /** Motor de preço (cinco indicadores independentes). Sem ele, /price* responde not_configured. */
  price?: PriceEngine;
  /** Provedores externos (estado e limites). Só leitura; nunca expõe chave. */
  external?: ExternalProviders;
  /** Kiryat Universal Token & Market API (/tokens…, /network/health). Sem ele, essas rotas respondem not_configured. */
  universal?: UniversalApi;
  /** Kiryat Global Price: emitido, travado, circulante, reserva e cobertura lidos do cofre (e do feed kiryat_price, se configurado). */
  globalPrice?: GlobalPrice;
  /** Chaves de API (opcionais). A API pública não exige chave; uma chave válida dá limite próprio e, com o escopo `monitor`, acesso às métricas. Guarda-se só o SHA-256 da chave. */
  apiKeys?: ApiKeyConfig[];
  /** Uma entrada por requisição à API (sem IP em claro, sem query, sem chave). */
  accessLog?: (e: AccessLogEntry) => void;
  /** Requisições simultâneas por cliente (padrão 16). */
  maxConcurrent?: number;
  host?: string;
  port?: number;
  /** Requisições por IP por janela (padrão 120 / 60 s). */
  rateLimit?: { limit: number; windowMs: number };
  /** Lê o IP de X-Forwarded-For (use SOMENTE atrás de proxy confiável). O valor é contado A PARTIR DA DIREITA: o proxy confiável acrescenta o IP real ao fim; valores à esquerda são controlados pelo cliente e ignorados. */
  trustProxy?: boolean;
  /** Quantos proxies confiáveis existem na frente (padrão 1). */
  proxyHops?: number;
  now?: () => number;
  /** Nome exibido no rodapé/docs. */
  publicUrl?: string;
}

export interface ApiKeyConfig { id: string; sha256: string; limit?: number; scopes?: string[] }
export interface AccessLogEntry { at: string; requestId: string; method: string; route: string; status: number; ms: number; client: string; key: string | null }
export interface ParamDoc { name: string; in: 'path' | 'query'; description: string; required?: boolean; schema?: string; example?: string }
interface Ctx { p: Record<string, string>; q: URLSearchParams; svc: ScanService; pf?: PortfolioService; mon?: PortfolioMonitor; mk?: MarketService; mmon?: MarketMonitor; reg?: RegistryView; ti?: { query: TokenIndexQuery; follower?: TokenFollower }; pools?: PoolsView; price?: PriceEngine; ext?: ExternalProviders; uni?: UniversalApi; gp?: GlobalPrice; metrics?: () => unknown }
interface RouteDef { pattern: string; summary: string; description?: string; params: ParamDoc[]; ttl: number; run: (c: Ctx) => Promise<unknown>; /** Esquema da resposta em components.schemas. */ schema?: string; /** Exige chave de API com este escopo; a resposta nunca é guardada em cache. */ scope?: string; tag?: string }

const NET: ParamDoc = { name: 'network', in: 'path', description: 'Network id (see /networks), e.g. ethereum, solana.', required: true, example: 'solana' };
const CURSOR: ParamDoc = { name: 'cursor', in: 'query', description: 'Opaque cursor returned as nextCursor by the previous page.' };
const LIMIT: ParamDoc = { name: 'limit', in: 'query', description: 'Page size, 1–100 (default 25).', schema: 'integer' };
const qi = (q: URLSearchParams, k: string): number | undefined => { const v = q.get(k); if (v === null || v === '') return undefined; if (!/^\d{1,4}$/.test(v)) throw new ChainIntelError('invalid_input', `${k} must be an integer`); return Number(v); };
const qs = (q: URLSearchParams, k: string, max = 200): string | undefined => {
  const v = q.get(k);
  if (v === null || v === '') return undefined;
  if (v.length > max || /[\u0000-\u001f]/.test(v)) throw new ChainIntelError('invalid_input', `${k} is invalid`);
  return v;
};
const PF_ITEMS: ParamDoc = { name: 'items', in: 'query', description: 'Comma-separated network:address[:token+token] (1–20). Public addresses only. On networks that cannot discover all tokens (e.g. EVM without indexer) list token contracts after the second colon.', required: true, example: 'ethereum:0x…:0xTOKEN,solana:<address>' };
const pf = (c: Ctx): PortfolioService => { if (!c.pf) throw new ChainIntelError('not_configured', 'portfolio module is not enabled on this server'); return c.pf; };
const pfItems = (c: Ctx) => pf(c).parseItems(qs(c.q, 'items', 4000) ?? '');
const mk = (c: Ctx): MarketService => { if (!c.mk) throw new ChainIntelError('not_configured', 'market module is not enabled on this server'); return c.mk; };
const mkPair = (c: Ctx) => parsePair(qs(c.q, 'base', 12), qs(c.q, 'quote', 12));
const mkVenue = (c: Ctx): string => qs(c.q, 'venue', 20) ?? '';
const MK_PAIR: ParamDoc[] = [{ name: 'base', in: 'query', description: 'Base asset, e.g. BTC.', required: true, example: 'BTC' }, { name: 'quote', in: 'query', description: 'Quote asset, e.g. USDT, USD, USDC.', required: true, example: 'USDT' }];
const MK_VENUE: ParamDoc = { name: 'venue', in: 'query', description: 'binance | kraken | okx (see /market/info).', required: true, example: 'binance' };
const page = (c: Ctx) => ({ cursor: qs(c.q, 'cursor', 512), limit: qi(c.q, 'limit') });
const num = (c: Ctx, k: string): string | undefined => { const v = qs(c.q, k, 30); if (v !== undefined && !/^\d{1,30}$/.test(v)) throw new ChainIntelError('invalid_input', `${k} must be a number`); return v; };

const MINT: ParamDoc = { name: 'mint', in: 'path', description: 'Mint address of a token this server indexes (see /index/tokens).', required: true };
const ti = (c: Ctx): TokenIndexQuery => { if (!c.ti) throw new ChainIntelError('not_configured', 'token index is not enabled on this server'); return c.ti.query; };
/** Mint do caminho: endereço bem formado E seguido com sucesso por este índice. */
const tiMint = (c: Ctx): string => {
  const q = ti(c), m = c.p.mint ?? '';
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(m)) throw new ChainIntelError('invalid_address', 'mint is not a valid Solana address');
  const f = q.followed(m);
  if (!f) throw new ChainIntelError('not_found', 'this mint is not in the token index');
  if (f.state !== 'ok') throw new ChainIntelError('not_found', f.state === 'not_a_mint' ? 'this address is not a token mint; nothing was indexed' : f.state === 'invalid_address' ? 'the network rejects this address; nothing was indexed' : 'this mint was not found on-chain; nothing was indexed');
  return m;
};
const TI_NOTE = 'Only finalized transactions are indexed.';
const pl = (c: Ctx): PoolsView => { if (!c.pools) throw new ChainIntelError('not_configured', 'pool discovery is not enabled on this server'); return c.pools; };
const pr = (c: Ctx): PriceEngine => { if (!c.price) throw new ChainIntelError('not_configured', 'price engine is not enabled on this server'); return c.price; };
const un = (c: Ctx): UniversalApi => { if (!c.uni) throw new ChainIntelError('not_configured', 'the token & market API is not enabled on this server'); return c.uni; };
const UMINT: ParamDoc = { name: 'mint', in: 'path', description: 'Mint address of a token tracked by this server (see /tokens). Any other mint answers 404 TOKEN_NOT_TRACKED and triggers no lookup.', required: true, example: 'AeAQdgjGqtHErysb5FBvUxNxmob2mVBGnEXdmULJ7dH9' };
const U_NOTE = 'A field without reliable information is null — never zero and never an artificial US$ 1.';
const PL_NOTE = 'External sources (Raydium, DexScreener, Jupiter) only provide leads: a pool is listed after this server verified on-chain, at finalized, that the pool account exists, is owned by the expected AMM program, stores both mints, and references exactly one vault per mint. Reserves are the vault balances read on-chain. USD figures come from the named external source.';

export const ROUTES: RouteDef[] = [
  { pattern: '/health', summary: 'Service health', description: 'Liveness plus how many networks are enabled/verified and the state of local indexers.', params: [], ttl: 2, run: async (c) => { const n = c.svc.networks(); return { status: 'ok', networks: { total: n.length, enabled: n.filter((x) => x.configured).length, ready: n.filter((x) => x.status === 'ready').length, fixtureOnly: n.filter((x) => x.verification === 'fixture').length } }; } },
  { pattern: '/networks', summary: 'List networks', description: 'All known networks with enablement, verification level (fixture = tested only against simulated responses), finality model and which sections each network supports.', params: [], ttl: 30, run: async (c) => ({ networks: c.svc.networks() }) },
  { pattern: '/home', summary: 'Home dashboard', description: 'Latest blocks/transactions, activity estimates and service status for one network (without `network`, only the network list).', params: [{ name: 'network', in: 'query', description: 'Network id.', example: 'solana' }], ttl: 4, run: (c) => c.svc.home(qs(c.q, 'network', 40)) },
  { pattern: '/search', summary: 'Universal search', description: 'Classifies the text as transaction hash, address/contract, block number/hash, token or network and lists interpretations. With resolve=true, a limited number of candidates are confirmed on-chain.', params: [{ name: 'q', in: 'query', description: 'Text to search (1–256 chars).', required: true, example: '0x…' }, { name: 'network', in: 'query', description: 'Restrict to one network.' }, { name: 'resolve', in: 'query', description: 'true to check existence on the networks.', schema: 'boolean' }], ttl: 5, run: (c) => c.svc.search(qs(c.q, 'q', 256) ?? '', { network: qs(c.q, 'network', 40), resolve: c.q.get('resolve') === 'true' }) },
  { pattern: '/networks/{network}/blocks/{ref}', summary: 'Block', description: 'ref = block number, block hash, `latest` or `finalized`. Transactions are paginated.', params: [NET, { name: 'ref', in: 'path', description: 'Block number, hash, latest or finalized.', required: true, example: 'latest' }, CURSOR, LIMIT], ttl: 5, run: (c) => c.svc.block(c.p.network!, c.p.ref!, page(c)) },
  { pattern: '/networks/{network}/transactions/{hash}', summary: 'Transaction', description: 'Transaction with finality/confirmations, token transfers and events. Each part reports its own availability.', params: [NET, { name: 'hash', in: 'path', description: 'Transaction hash/signature/digest.', required: true }], ttl: 5, run: (c) => c.svc.transaction(c.p.network!, c.p.hash!) },
  { pattern: '/networks/{network}/addresses/{address}', summary: 'Address / wallet', description: 'Wallet, native balance, token balances and asset distribution (by value only when a price source is configured).', params: [NET, { name: 'address', in: 'path', description: 'Address in the network format.', required: true }], ttl: 5, run: (c) => c.svc.address(c.p.network!, c.p.address!) },
  { pattern: '/networks/{network}/addresses/{address}/history', summary: 'Address history', description: 'Transaction history. Filters not supported by the network are applied to the loaded page and flagged in warnings.', params: [NET, { name: 'address', in: 'path', description: 'Address.', required: true }, CURSOR, LIMIT, { name: 'status', in: 'query', description: 'success | failed | pending | unknown' }, { name: 'from', in: 'query', description: 'Start date (YYYY-MM-DD or ISO).' }, { name: 'to', in: 'query', description: 'End date (inclusive).' }, { name: 'fromBlock', in: 'query', description: 'Minimum block.' }, { name: 'toBlock', in: 'query', description: 'Maximum block.' }], ttl: 5, run: (c) => c.svc.history(c.p.network!, c.p.address!, { ...page(c), status: qs(c.q, 'status', 20), from: qs(c.q, 'from', 40), to: qs(c.q, 'to', 40), fromBlock: num(c, 'fromBlock'), toBlock: num(c, 'toBlock') }) },
  { pattern: '/networks/{network}/addresses/{address}/transfers', summary: 'Address transfers', params: [NET, { name: 'address', in: 'path', description: 'Address.', required: true }, CURSOR, LIMIT, { name: 'asset', in: 'query', description: 'Token id/contract/mint.' }, { name: 'fromBlock', in: 'query', description: 'Minimum block.' }, { name: 'toBlock', in: 'query', description: 'Maximum block.' }, { name: 'direction', in: 'query', description: 'in | out (applied to the loaded page).' }], ttl: 5, run: (c) => c.svc.addressTransfers(c.p.network!, c.p.address!, { ...page(c), asset: qs(c.q, 'asset', 200), fromBlock: num(c, 'fromBlock'), toBlock: num(c, 'toBlock'), direction: qs(c.q, 'direction', 3) }) },
  { pattern: '/networks/{network}/addresses/{address}/nfts', summary: 'Address NFTs', description: 'Only when the network adapter supports NFTs; otherwise the section reports unsupported.', params: [NET, { name: 'address', in: 'path', description: 'Address.', required: true }, CURSOR, LIMIT], ttl: 10, run: (c) => c.svc.nfts(c.p.network!, c.p.address!, page(c)) },
  { pattern: '/addresses/{address}/activity', summary: 'Activity across networks', description: 'Checks the same address on every enabled network that accepts its format (bounded number of lookups).', params: [{ name: 'address', in: 'path', description: 'Address.', required: true }], ttl: 10, run: (c) => c.svc.activity(c.p.address!) },
  { pattern: '/networks/{network}/contracts/{address}', summary: 'Contract', description: 'Contract data, verified source (only if a verification source is configured), ABI (verified or labelled standard interface), events, transactions and token association.', params: [NET, { name: 'address', in: 'path', description: 'Contract address.', required: true }], ttl: 10, run: (c) => c.svc.contract(c.p.network!, c.p.address!) },
  { pattern: '/networks/{network}/contracts/{address}/events', summary: 'Contract events', params: [NET, { name: 'address', in: 'path', description: 'Contract address.', required: true }, CURSOR, LIMIT, { name: 'fromBlock', in: 'query', description: 'Minimum block.' }, { name: 'toBlock', in: 'query', description: 'Maximum block.' }], ttl: 5, run: (c) => c.svc.contractEvents(c.p.network!, c.p.address!, { ...page(c), fromBlock: num(c, 'fromBlock'), toBlock: num(c, 'toBlock') }) },
  { pattern: '/networks/{network}/tokens/{id}', summary: 'Token', description: 'Token metadata and recent transfers. Holder lists are reported as unavailable unless a full-chain indexer exists.', params: [NET, { name: 'id', in: 'path', description: 'Token contract / mint / coin type.', required: true }], ttl: 10, run: (c) => c.svc.token(c.p.network!, c.p.id!) },
  { pattern: '/networks/{network}/tokens/{id}/intelligence', summary: 'Token intelligence', description: 'Detailed token analysis. EVERY value carries origin = onchain | third-party | estimated | unavailable (+ source, basis, reason). Includes metadata, supply, holders and concentration, transfers, mint/burn, market data (only from configured sources), administrative permissions and technical risk indicators. It never states that a token is safe, legitimate or backed.', params: [NET, { name: 'id', in: 'path', description: 'Token contract / mint.', required: true }, { name: 'priceDays', in: 'query', description: 'Price history window in days, 1–365 (default 30).', schema: 'integer' }, { name: 'holdersLimit', in: 'query', description: 'Holders listed, 1–200 (default 50).', schema: 'integer' }], ttl: 20, run: (c) => c.svc.tokenIntelligence(c.p.network!, c.p.id!, { priceDays: qi(c.q, 'priceDays'), holdersLimit: qi(c.q, 'holdersLimit') }) },
  { pattern: '/tokens/compare', summary: 'Compare tokens', description: 'Side-by-side comparison of 2–5 tokens. No ranking or scoring; each cell keeps its data origin. Failed tokens are reported per item.', params: [{ name: 'items', in: 'query', description: 'Comma-separated network:id pairs (2–5).', required: true, example: 'ethereum:0x…,solana:<mint>' }], ttl: 20, run: (c) => c.svc.compareTokens(qs(c.q, 'items', 900) ?? '') },
  { pattern: '/registry/assets/{network}/{mint}', summary: 'Registry asset (identity + indexing)', description: 'Kiryat Universal Token Registry view of one asset, identified by network + mint. Two independent parts: `identity` (read from Kiryat Ident; registered is NOT the same as verified, and neither is on-chain confirmation) and `indexing` (what this Scan instance can read of the asset right now). `asset` is the canonical record with indexing filled in, or null when no identity is registered. Read-only.', params: [{ name: 'network', in: 'path', description: 'Registry network: solana | solana-devnet.', required: true, example: 'solana' }, { name: 'mint', in: 'path', description: 'Mint address.', required: true }], ttl: 5, run: (c) => { if (!c.reg) throw new ChainIntelError('not_configured', 'registry module is not enabled on this server'); return c.reg.asset(c.p.network!, c.p.mint!); } },
  { pattern: '/registry/identified', summary: 'Identified assets (synchronized from Kiryat Ident)', description: 'Assets listed in the Kiryat Ident registry that this Scan synchronized and validated on-chain by itself (mint exists, token program, decimals, name/symbol, metadata). On-chain values and identity values are kept in separate fields, each with its origin; displayed name/symbol come from the chain. Status: IDENTIFIED, VERIFIED_BY_KIRYAT, UNVERIFIED, SUSPENDED (INDEXED applies only to assets without a registered identity, see the per-asset route). VERIFIED_BY_KIRYAT is a verification by Kiryat itself, not a third-party certification. Read-only.', params: [{ name: 'status', in: 'query', description: 'IDENTIFIED | VERIFIED_BY_KIRYAT | UNVERIFIED | SUSPENDED' }, { name: 'network', in: 'query', description: 'solana | solana-devnet' }, CURSOR, LIMIT], ttl: 10, run: (c) => { if (!c.reg) throw new ChainIntelError('not_configured', 'registry module is not enabled on this server'); const st = qs(c.q, 'status', 30); const nw = qs(c.q, 'network', 30); const lim = qi(c.q, 'limit'); const cur = qs(c.q, 'cursor', 120); return c.reg.identified({ ...(st ? { status: st } : {}), ...(nw ? { network: nw } : {}), ...(lim ? { limit: lim } : {}), ...(cur ? { cursor: cur } : {}) }); } },
  { pattern: '/registry/sync', summary: 'Identity synchronization status', description: 'When the registry was last synchronized from Kiryat Ident, whether the stored data is current or stale (source unreachable), how many items were rejected for being outside the contract, and counts per status.', params: [], ttl: 5, run: async (c) => { if (!c.reg) throw new ChainIntelError('not_configured', 'registry module is not enabled on this server'); return c.reg.syncStatus(); } },
  { pattern: '/registry/assets/{network}/{mint}/history', summary: 'Identified asset change history', description: 'Changes detected between synchronizations, newest first. Each entry says where the change came from: onchain (read by this Scan), kiryat-ident (identity record) or kiryat-scan (status/validation computed here).', params: [{ name: 'network', in: 'path', description: 'Registry network: solana | solana-devnet.', required: true, example: 'solana' }, { name: 'mint', in: 'path', description: 'Mint address.', required: true }], ttl: 10, run: async (c) => { if (!c.reg) throw new ChainIntelError('not_configured', 'registry module is not enabled on this server'); return c.reg.history(c.p.network!, c.p.mint!); } },
  { pattern: '/tokens', tag: 'tokens', schema: 'TokenList', summary: 'Tokens tracked by this server (standard summary)', description: 'Every token registered in Kiryat Ident (or listed by the operator), in the standard format, from the last pool lookup stored by the server (the list never triggers a new discovery). ' + U_NOTE, params: [{ name: 'cursor', in: 'query', description: 'Mint returned as nextCursor by the previous page.' }, { name: 'limit', in: 'query', description: 'Page size, 1–50 (default 20).', schema: 'integer' }], ttl: 15, run: async (c) => un(c).list({ cursor: qs(c.q, 'cursor', 44), limit: qi(c.q, 'limit') }) },
  { pattern: '/tokens/{mint}', tag: 'tokens', schema: 'TokenSummary', summary: 'Token: standard summary', description: 'Network, mint, name, symbol, identity status, reference price, market price, reserve value, pool liquidity, circulating and total supply, 24h volume, price source, pool id, timestamp, data confidence and market status. marketPriceUsd is filled only when marketStatus is PRICE_AVAILABLE. ' + U_NOTE, params: [UMINT], ttl: 5, run: async (c) => un(c).token(c.p.mint ?? '') },
  { pattern: '/tokens/{mint}/identity', tag: 'tokens', summary: 'Token: identity', description: 'Identity of the token: what is registered in Kiryat Ident and what this server read on-chain, kept apart. Registered is not the same as verified.', params: [UMINT], ttl: 15, run: async (c) => { const m = un(c).mint(c.p.mint ?? ''); if (!c.reg) throw new ChainIntelError('not_configured', 'registry module is not enabled on this server'); return c.reg.asset('solana', m); } },
  { pattern: '/tokens/{mint}/price', tag: 'tokens', summary: 'Token: reference price and market price (separate)', description: 'Reference price (policy stored in the vault contract) and market price (reserves of AMM pools verified on-chain), each with source, pool, timestamp, method and reliability, plus the USD quotes used. ' + U_NOTE, params: [UMINT], ttl: 5, run: async (c) => un(c).price(c.p.mint ?? '') },
  { pattern: '/tokens/{mint}/market', tag: 'tokens', summary: 'Token: market status, volume and comparison', description: 'Market status (PRICE_AVAILABLE, PRICE_UNAVAILABLE, STALE_PRICE, LOW_LIQUIDITY, PRICE_DISPUTED), spot and TWAP, manipulation/divergence flags, 24h volume (declared by an external source, labelled as such), and what external providers report for the token. ' + U_NOTE, params: [UMINT], ttl: 5, run: async (c) => un(c).market(c.p.mint ?? '') },
  { pattern: '/tokens/{mint}/liquidity', tag: 'tokens', summary: 'Token: pool liquidity', description: 'Liquidity available for trading: vault balances of verified AMM pools, per pool, with depth and fee. Vault reserves of the platform are NOT liquidity and are not included.', params: [UMINT], ttl: 5, run: async (c) => un(c).liquidity(c.p.mint ?? '') },
  { pattern: '/tokens/{mint}/reserves', tag: 'tokens', summary: 'Token: verified reserves', description: 'Reserves verified on-chain (balance of the platform vault in the quote asset) and the reference price they support. null when the token has no vault. Having reserves does not make a token worth US$ 1.', params: [UMINT], ttl: 5, run: async (c) => un(c).reserves(c.p.mint ?? '') },
  { pattern: '/tokens/{mint}/global-price', tag: 'tokens', summary: 'Token: Kiryat Global Price (supply, reserve, coverage)', description: 'Issued, locked in the vault, available for sale, circulating (issued minus locked), reserve (official USDC/USDT held by the vault: reserveAmount in units of that asset, reserveUsd by its USD quote, null without a quote), coverage (reserve / circulating, rounded down) and redemption value, read by this server from the vault accounts at one finalized slot, with the account addresses. redemptionValueUsd is "1.00" only with coverage of 100% or more AND a 1 token = 1 dollar redemption; otherwise it is null and status explains why (UNDERCOVERED, NO_CIRCULATION, UNVERIFIED, STALE, UNAVAILABLE). When a kiryat_price program is configured, its on-chain feed is shown next to this reading, with matchesScanReading. ' + U_NOTE, params: [UMINT], ttl: 5, run: async (c) => { if (!c.gp) throw new ChainIntelError('not_configured', 'Kiryat Global Price is not enabled on this server'); return c.gp.report(c.p.mint ?? ''); } },
  { pattern: '/tokens/{mint}/supply', tag: 'tokens', summary: 'Token: circulating and total supply', description: 'Circulating supply (total minus platform vault stock minus burn addresses) with the criteria used, and total supply.', params: [UMINT], ttl: 5, run: async (c) => un(c).supply(c.p.mint ?? '') },
  { pattern: '/tokens/{mint}/holders', tag: 'tokens', summary: 'Token: holders', description: 'Balance per owner, largest first, when this server indexes the token. Otherwise available=false and items=null (nothing is estimated).', params: [UMINT, { name: 'limit', in: 'query', description: 'Items, 1–100.', schema: 'integer' }], ttl: 5, run: async (c) => un(c).holders(c.p.mint ?? '', qi(c.q, 'limit')) },
  { pattern: '/tokens/{mint}/transactions', tag: 'tokens', summary: 'Token: transactions', description: 'Indexed transactions that touched the mint, newest first, when this server indexes the token. Otherwise available=false and items=null.', params: [UMINT, CURSOR, { name: 'limit', in: 'query', description: 'Page size, 1–100.', schema: 'integer' }], ttl: 5, run: async (c) => un(c).transactions(c.p.mint ?? '', page(c)) },
  { pattern: '/tokens/{mint}/pools', tag: 'tokens', summary: 'Token: AMM pools', description: 'Pools of the token verified on-chain, with reserves, price and the split of the supply between pools, platform vault and wallets. The pool detail is at /pools/{poolId}.', params: [UMINT], ttl: 5, run: async (c) => un(c).pools(c.p.mint ?? '') },
  { pattern: '/network/health', tag: 'network', schema: 'NetworkHealth', summary: 'Network and data sources health', description: 'Whether the Solana node answers (finalized slot), when pools were last synchronized, the token index state and the health of each external provider. No node address, key, quota or other administrative data.', params: [], ttl: 5, run: async (c) => un(c).health() },
  { pattern: '/monitor/metrics', tag: 'monitor', scope: 'monitor', summary: 'API metrics (restricted)', description: 'Requests, status classes, latency and rate-limit hits per route since the server started. Requires an API key with the `monitor` scope (header x-api-key).', params: [], ttl: 0, run: async (c) => c.metrics!() },
  { pattern: '/providers/external', summary: 'External data providers: health, limits and usage', description: 'One independent adapter per provider (Helius RPC, Raydium API V3, Jupiter Token API, Jupiter Price API, Birdeye, DexScreener): health, circuit breaker, counters, rate limit, plan budget in use, the plan facts read from the official documentation and the required attribution. Never returns keys, headers or query strings.', params: [], ttl: 5, run: async (c) => { if (!c.ext) throw new ChainIntelError('not_configured', 'external providers are not enabled on this server'); return c.ext.status(); } },
  { pattern: '/price/info', summary: 'Price engine: states, sources, thresholds and criteria', description: 'The five price states, the enabled USD quote providers, every threshold in use (liquidity, staleness, divergence, TWAP window) and the documented criteria for circulating supply.', params: [], ttl: 60, run: async (c) => pr(c).info() },
  { pattern: '/price/tokens/{mint}', summary: 'Price report of a token (five independent indicators)', description: 'For a tracked mint: referencePrice (the policy applied by the vault contract, read on-chain), marketPrice (computed from AMM pools validated on-chain; spot and TWAP), reserveValue (vault balance verified on-chain), poolLiquidity (tradable depth in validated pools) and circulatingSupply (documented criteria). They are never mixed. state is one of PRICE_AVAILABLE, PRICE_UNAVAILABLE, STALE_PRICE, LOW_LIQUIDITY, PRICE_DISPUTED. Every value carries usd, source, mint, pool, timestamp, method and reliability. External providers only convert the counter asset to USD and serve as comparison; no price is invented and no asset is assumed to be worth US$ 1.', params: [MINT], ttl: 5, run: async (c) => pr(c).report(c.p.mint ?? '') },
  { pattern: '/pools', summary: 'AMM pools known to this server', description: 'Tokens tracked for pool discovery with their status (POOLS_FOUND, POOL_NOT_FOUND, UNAVAILABLE) and validated pools. ' + PL_NOTE, params: [], ttl: 5, run: async (c) => pl(c).list() },
  { pattern: '/pools/sync', summary: 'Pool discovery status', description: 'Enabled sources, tracked tokens, last run and counts per status.', params: [], ttl: 5, run: async (c) => pl(c).status() },
  { pattern: '/pools/tokens/{mint}', summary: 'AMM pools of a token', description: 'Pools of a tracked mint (registered in Kiryat Ident or listed by the operator): pool id, AMM protocol and program, both assets, vault reserves, price, buy/sell operations, liquidity history and price changes. status=POOL_NOT_FOUND means every source answered and no pool passed on-chain validation; UNAVAILABLE means the lookup could not be completed (it does NOT mean there is no pool). assets separates pool liquidity, platform vault reserves, wallet balances and total supply; each token account is counted once. No pool is ever created and no funds are moved. ' + PL_NOTE, params: [MINT], ttl: 5, run: async (c) => pl(c).token(c.p.mint ?? '') },
  { pattern: '/pools/{poolId}', summary: 'AMM pool detail', description: 'A validated pool by its id, with the token it is associated to, operations, price changes and liquidity history. 404 POOL_NOT_FOUND when no validated pool has this id. ' + PL_NOTE, params: [{ name: 'poolId', in: 'path', description: 'Pool id (the AMM pool account address).', required: true }], ttl: 5, run: async (c) => pl(c).pool(c.p.poolId ?? '') },
  { pattern: '/index/tokens', summary: 'Token index status', description: 'Tokens this server indexes transaction by transaction, with how far each one is (finalized slot, pending transactions, whether the history is complete) and the health of the RPC endpoints. ' + TI_NOTE, params: [], ttl: 2, run: async (c) => { ti(c); if (!c.ti!.follower) return { mints: c.ti!.query.tokens() }; const s = c.ti!.follower.status(); return { ...s, endpoints: s.endpoints.map((e) => ({ id: e.id, state: e.state, lagSlots: e.lagSlots, latencyMs: e.latencyMs, successRatePct: e.successRatePct })) }; } },
  { pattern: '/index/tokens/{mint}', summary: 'Indexed token summary', description: 'Coverage of the index for this mint, its creation (transaction, decimals, authorities), authority changes, current supply (derived from the index when the history starts at creation, otherwise from the last direct chain read), counters and the last reconciliation against the chain. ' + TI_NOTE, params: [MINT], ttl: 2, run: async (c) => ti(c).summary(tiMint(c)) },
  { pattern: '/index/tokens/{mint}/transactions', summary: 'Indexed transactions of a token', description: 'Every indexed transaction that touched the mint, newest first, including FAILED ones (success=false; a failed transaction moves nothing). ' + TI_NOTE, params: [MINT, CURSOR, LIMIT], ttl: 2, run: async (c) => ti(c).transactions(tiMint(c), page(c)) },
  { pattern: '/index/tokens/{mint}/transfers', summary: 'Indexed transfers, mints and burns', description: 'Token movements newest first. kind: spl-transfer | spl-mint | spl-burn. Amounts are raw integers as text. ' + TI_NOTE, params: [MINT, { name: 'kind', in: 'query', description: 'spl-transfer | spl-mint | spl-burn' }, CURSOR, LIMIT], ttl: 2, run: async (c) => { const k = qs(c.q, 'kind', 20); if (k !== undefined && !['spl-transfer', 'spl-mint', 'spl-burn'].includes(k)) throw new ChainIntelError('invalid_input', 'kind must be spl-transfer, spl-mint or spl-burn'); return ti(c).transfers(tiMint(c), { ...page(c), ...(k ? { kind: k as 'spl-transfer' } : {}) }); } },
  { pattern: '/index/tokens/{mint}/accounts', summary: 'Token accounts and balances', description: 'Current balance of each token account of the mint, largest first. origin=index: from the last indexed transaction that touched the account; origin=snapshot: from the last direct chain read. ' + TI_NOTE, params: [MINT, LIMIT, { name: 'closed', in: 'query', description: '1 to include closed accounts.' }], ttl: 2, run: async (c) => ti(c).accounts(tiMint(c), { ...(qi(c.q, 'limit') !== undefined ? { limit: qi(c.q, 'limit')! } : {}), includeClosed: c.q.get('closed') === '1' }) },
  { pattern: '/index/tokens/{mint}/holders', summary: 'Holders', description: 'Balance per OWNER (sum of that owner\'s token accounts), largest first, with the share of supply. An owner can be a program-controlled address (pool, vault), not a person. ' + TI_NOTE, params: [MINT, LIMIT], ttl: 2, run: async (c) => ti(c).holders(tiMint(c), qi(c.q, 'limit') !== undefined ? { limit: qi(c.q, 'limit')! } : {}) },
  { pattern: '/index/tokens/{mint}/supply', summary: 'Supply and its changes', description: 'Current supply and every mint/burn, newest first, with the running supply when the index has the creation of the mint. indexDerived and chain (last direct read) are reported separately. ' + TI_NOTE, params: [MINT, CURSOR, LIMIT], ttl: 2, run: async (c) => ti(c).supply(tiMint(c), page(c)) },
  { pattern: '/index/tokens/{mint}/trades', summary: 'Trade history', description: 'Swaps involving the token, newest first. A trade is INFERRED from balance changes: an owner that did not sign received one token and paid another in a transaction that calls a program. venue is filled only when that program is a known AMM. price = units of the other token per 1 unit of this token. ' + TI_NOTE, params: [MINT, CURSOR, LIMIT], ttl: 2, run: async (c) => ti(c).trades(tiMint(c), page(c)) },
  { pattern: '/index/tokens/{mint}/pools', summary: 'Pools and reserves', description: 'Pairs of vaults seen trading or receiving/returning liquidity of this token, with the program, the AMM name when known, and the reserves (last indexed balance of each vault). category tells an AMM pool from a platform vault (a vault is NOT trading liquidity) and from an unknown program. ' + TI_NOTE, params: [MINT], ttl: 2, run: async (c) => ({ items: ti(c).pools(tiMint(c)) }) },
  { pattern: '/index/tokens/{mint}/liquidity', summary: 'Liquidity deposits and withdrawals', description: 'Both vaults of a pool went up (deposit) or down (withdraw) in one transaction. Recorded only for known AMMs or when a share token was minted/burned in the same transaction. ' + TI_NOTE, params: [MINT, CURSOR, LIMIT], ttl: 2, run: async (c) => ti(c).liquidity(tiMint(c), page(c)) },
  { pattern: '/index/tokens/{mint}/programs', summary: 'Programs called', description: 'Programs (smart contracts) invoked by the indexed transactions of the token. name/kind come from a catalog of known programs and are informational.', params: [MINT], ttl: 5, run: async (c) => ({ items: ti(c).programs(tiMint(c)) }) },
  { pattern: '/index/tokens/{mint}/reconciliation', summary: 'Reconciliation against the chain', description: 'Last comparisons between the index and a direct finalized read of the chain (supply and token account balances): consistent, mismatch (differences listed) or incomplete. gaps lists accounts whose indexed history has a hole (a movement whose starting balance is not the ending balance of the previous one).', params: [MINT], ttl: 5, run: async (c) => { const m = tiMint(c); const s = ti(c).snapshot(m); return { items: ti(c).reconciliations(m), lastChainRead: s ? { slot: s.slot, supply: s.supply, source: s.source, accounts: s.accounts.length, takenAt: s.takenAt } : null }; } },
  { pattern: '/portfolio', summary: 'Portfolio snapshot', description: 'Balances of PUBLIC addresses across networks (up to 20), token list, estimated fiat valuation, distribution by network and by asset. Querying an address does not mean controlling it; the API never accepts seed phrases or private keys (inputs that look like one are rejected with 400 and not processed). Every value carries origin, source, read time and a confidence level; balances are point-in-time RPC reads, never "real time". Valuation exists only when the operator configured a price source (and an FX source for non-USD).', params: [PF_ITEMS, { name: 'fiat', in: 'query', description: 'ISO-4217 code, e.g. USD, BRL (needs an FX source; otherwise USD is shown with a note).', example: 'USD' }, { name: 'refresh', in: 'query', description: 'true to bypass the short read cache.', schema: 'boolean' }], ttl: 5, run: (c) => pf(c).snapshot(pfItems(c), { fiat: qs(c.q, 'fiat', 3), refresh: c.q.get('refresh') === 'true' }) },
  { pattern: '/portfolio/movements', summary: 'Portfolio movements', description: 'Merged recent token/native transfers of the listed addresses with direction in/out/self. Each address reports whether its list is complete, partial or unavailable (networks without a transfer indexer return a bounded recent window or nothing).', params: [PF_ITEMS, LIMIT], ttl: 5, run: (c) => pf(c).movements(pfItems(c), { limit: qi(c.q, 'limit') }) },
  { pattern: '/portfolio/transactions', summary: 'Portfolio transactions', description: 'Merged recent transaction history of the listed addresses. Networks that cannot list history per address report it as unavailable with what is required.', params: [PF_ITEMS, LIMIT], ttl: 5, run: (c) => pf(c).transactions(pfItems(c), { limit: qi(c.q, 'limit') }) },
  { pattern: '/portfolio/info', summary: 'Portfolio module info', description: 'Which price/FX sources are configured and request limits.', params: [], ttl: 30, run: async (c) => ({ ...pf(c).capabilities(), watch: !!c.mon }) },
  { pattern: '/portfolio/watch', summary: 'Operator watchlist status', description: 'Favorites watched server-side by the operator: last run, last read, estimated total and recent alert events. 404 not_configured when no watchlist is configured.', params: [], ttl: 5, run: async (c) => { if (!c.mon) throw new ChainIntelError('not_configured', 'no operator watchlist is configured (set KIRYAT_WATCHLIST)'); return c.mon.status(); } },
  { pattern: '/market/info', summary: 'Market module info', description: 'Enabled exchanges, aggregator, on-chain and reference sources, and the five data DOMAINS that are never mixed: exchange, onchain, aggregator, independent and account (account data is never exposed by this public API).', params: [], ttl: 30, run: async (c) => mk(c).info() },
  { pattern: '/market/pairs', summary: 'Trading pairs of an exchange', description: 'Domain: exchange. Pairs listed by the venue, optionally filtered by base/quote.', params: [MK_VENUE, { name: 'base', in: 'query', description: 'Filter by base asset.' }, { name: 'quote', in: 'query', description: 'Filter by quote asset.' }], ttl: 30, run: (c) => mk(c).pairs(mkVenue(c), { base: qs(c.q, 'base', 12), quote: qs(c.q, 'quote', 12) }) },
  { pattern: '/market/compare', summary: 'Compare providers for a pair', description: 'Domain exchange (one entry per venue) + domain independent (reference, validation only). Returns every venue price with source, time and per-source checks, a cross-source validation (median, outliers, stale or crossed-book detection) and 24h change with its basis. An exchange price is the order-book price of that venue: it is NOT proof of reserves or of liquidity in any contract.', params: [...MK_PAIR, { name: 'venues', in: 'query', description: 'Comma-separated subset of venues (default: all enabled).' }, { name: 'referenceId', in: 'query', description: 'Override the independent-source asset id (e.g. bitcoin).' }], ttl: 3, run: (c) => mk(c).compare(mkPair(c), { venues: (qs(c.q, 'venues', 100) ?? '').split(',').filter(Boolean), referenceId: qs(c.q, 'referenceId', 60) }) },
  { pattern: '/market/candles', summary: 'Price history (candles)', description: 'Domain: exchange. OHLCV candles with percent change over the window. The last candle may still be forming.', params: [MK_VENUE, ...MK_PAIR, { name: 'interval', in: 'query', description: '1m, 5m, 15m, 1h, 4h, 1d (default 1h).' }, { name: 'limit', in: 'query', description: '2–500 (default 100).', schema: 'integer' }], ttl: 10, run: (c) => mk(c).candles(mkVenue(c), mkPair(c), (qs(c.q, 'interval', 4) ?? '1h') as Interval, qi(c.q, 'limit') ?? 100) },
  { pattern: '/market/book', summary: 'Order book depth', description: 'Domain: exchange. Order-book snapshot with spread, depth within ±0.5/1/2% of mid and estimated slippage for buy/sell notionals. A snapshot of one venue: not liquidity available in a contract and not proof of reserves.', params: [MK_VENUE, ...MK_PAIR, { name: 'depth', in: 'query', description: 'Levels requested, 5–500 (default 100).', schema: 'integer' }], ttl: 3, run: (c) => mk(c).book(mkVenue(c), mkPair(c), qi(c.q, 'depth') ?? 100) },
  { pattern: '/market/swap/quote', summary: 'Swap quote and route (aggregator)', description: 'Domain: aggregator (Jupiter). Three separate things: QUOTE (indicative amounts and price), ROUTE (legs/venues proposed) and EXECUTION (always "not-executed": Kiryat never builds, signs or sends swaps). amount is an integer in the smallest unit of the input token.', params: [{ name: 'inputMint', in: 'query', description: 'Input token mint (Solana).', required: true }, { name: 'outputMint', in: 'query', description: 'Output token mint (Solana).', required: true }, { name: 'amount', in: 'query', description: 'Integer, smallest unit of the input token.', required: true, example: '1000000000' }, { name: 'slippageBps', in: 'query', description: '0–5000 (default 50).', schema: 'integer' }, { name: 'inDecimals', in: 'query', description: 'Input token decimals (looked up when omitted and possible).', schema: 'integer' }, { name: 'outDecimals', in: 'query', description: 'Output token decimals.', schema: 'integer' }], ttl: 3, run: (c) => mk(c).swapQuote({ inputMint: qs(c.q, 'inputMint', 60) ?? '', outputMint: qs(c.q, 'outputMint', 60) ?? '', amount: qs(c.q, 'amount', 31) ?? '', ...(qi(c.q, 'slippageBps') !== undefined ? { slippageBps: qi(c.q, 'slippageBps')! } : {}), ...(qi(c.q, 'inDecimals') !== undefined ? { inDecimals: qi(c.q, 'inDecimals')! } : {}), ...(qi(c.q, 'outDecimals') !== undefined ? { outDecimals: qi(c.q, 'outDecimals')! } : {}) }) },
  { pattern: '/market/swap/execution', summary: 'Effective execution of a swap (on-chain evidence)', description: 'Reads the on-chain transfers of an ALREADY executed Solana transaction and reports what the wallet actually spent and received, optionally against a quoted output (units, not raw). Read-only evidence; it does not execute anything.', params: [{ name: 'txHash', in: 'query', description: 'Solana transaction signature.', required: true }, { name: 'wallet', in: 'query', description: 'Wallet address that swapped.', required: true }, { name: 'inputMint', in: 'query', description: 'Input mint.', required: true }, { name: 'outputMint', in: 'query', description: 'Output mint.', required: true }, { name: 'quotedOutUi', in: 'query', description: 'Quoted output in display units (optional).' }, { name: 'minOutUi', in: 'query', description: 'Minimum output accepted in display units (optional).' }], ttl: 10, run: (c) => mk(c).execution({ txHash: qs(c.q, 'txHash', 100) ?? '', wallet: qs(c.q, 'wallet', 60) ?? '', inputMint: qs(c.q, 'inputMint', 60) ?? '', outputMint: qs(c.q, 'outputMint', 60) ?? '', ...(qs(c.q, 'quotedOutUi', 40) ? { quotedOutUi: qs(c.q, 'quotedOutUi', 40)! } : {}), ...(qs(c.q, 'minOutUi', 40) ? { minOutUi: qs(c.q, 'minOutUi', 40)! } : {}) }) },
  { pattern: '/market/onchain', summary: 'On-chain pools and liquidity', description: 'Domain: onchain. Pools identified for a token by an operator-configured source, with reported liquidity and volume. Pool liquidity can be manipulated or withdrawn and is not comparable to exchange depth.', params: [{ name: 'network', in: 'query', description: 'Network id.', required: true, example: 'solana' }, { name: 'token', in: 'query', description: 'Token contract/mint.', required: true }], ttl: 10, run: (c) => mk(c).onchain(qs(c.q, 'network', 40) ?? '', qs(c.q, 'token', 100) ?? '') },
  { pattern: '/market/watch', summary: 'Operator market watchlist', description: 'Pairs watched server-side by the operator, with recent alert events. 404 not_configured when absent.', params: [], ttl: 5, run: async (c) => { if (!c.mmon) throw new ChainIntelError('not_configured', 'no operator market watchlist is configured'); return c.mmon.status(); } },
];

const compile = (pattern: string): RegExp => new RegExp('^' + pattern.replace(/\{(\w+)\}/g, '(?<$1>[^/]+)') + '$');
const COMPILED = ROUTES.map((r) => ({ r, re: compile(r.pattern) }));

export function openApiSpec(publicUrl = ''): Record<string, unknown> {
  const paths: Record<string, unknown> = {};
  for (const r of ROUTES) {
    paths[r.pattern] = { get: { summary: r.summary, ...(r.tag ? { tags: [r.tag] } : {}), ...(r.scope ? { security: [{ ApiKey: [] }] } : {}), ...(r.description ? { description: r.description } : {}), parameters: r.params.map((p) => ({ name: p.name, in: p.in, required: p.required ?? p.in === 'path', description: p.description, schema: { type: p.schema ?? 'string' }, ...(p.example ? { example: p.example } : {}) })), responses: { '200': { description: 'Envelope { data, meta }', content: { 'application/json': { schema: r.schema ? { type: 'object', required: ['data', 'meta'], properties: { data: { $ref: `#/components/schemas/${r.schema}` }, meta: { type: 'object' } } } : { $ref: '#/components/schemas/Envelope' } } } }, '401': { $ref: '#/components/responses/Error' }, '400': { $ref: '#/components/responses/Error' }, '404': { $ref: '#/components/responses/Error' }, '429': { $ref: '#/components/responses/Error' }, '502': { $ref: '#/components/responses/Error' } } } };
  }
  return {
    openapi: '3.1.0',
    info: { title: 'Kiryat Scan public API', version: '1', description: 'Includes the Kiryat Universal Token & Market API (tag `tokens`: /tokens, /tokens/{mint}/…, /pools/{poolId}, /network/health). Versioned by path (/api/v1); additions are backwards compatible, breaking changes get a new version. Read-only blockchain explorer API. Every section of every response reports its availability (ok, partial, unverified, unsupported, unavailable, error); absent data is never invented.' },
    servers: [{ url: `${publicUrl}/api/v1` }],
    paths,
    components: {
      securitySchemes: { ApiKey: { type: 'apiKey', in: 'header', name: 'x-api-key', description: 'Optional. Public endpoints need no key. A valid key gets its own rate limit; the `monitor` scope opens /monitor/metrics. An invalid key is rejected with 401.' } },
      schemas: {
        TokenSummary: { type: 'object', description: 'Standard token response. A field without reliable information is null; a missing price is never returned as zero or as US$ 1. Decimal values are strings.', required: ['network', 'mint', 'name', 'symbol', 'identityStatus', 'priceReferenceUsd', 'marketPriceUsd', 'reserveValueUsd', 'poolLiquidityUsd', 'circulatingSupply', 'totalSupply', 'volume24hUsd', 'priceSource', 'poolId', 'timestamp', 'dataConfidence', 'marketStatus', 'provenance'], properties: { network: { enum: ['solana'] }, mint: { type: 'string' }, name: { type: ['string', 'null'] }, symbol: { type: ['string', 'null'] }, identityStatus: { type: ['string', 'null'], description: 'IDENTIFIED, VERIFIED_BY_KIRYAT, UNVERIFIED, SUSPENDED, or null when there is no identity record.' }, priceReferenceUsd: { type: ['string', 'null'], description: 'Price practised by the vault contract (asset policy). Not a market price.' }, marketPriceUsd: { type: ['string', 'null'], description: 'Price from verified AMM pools. Filled only when marketStatus = PRICE_AVAILABLE.' }, reserveValueUsd: { type: ['string', 'null'], description: 'Reserves verified on-chain. Not liquidity.' }, poolLiquidityUsd: { type: ['string', 'null'], description: 'Liquidity of verified AMM pools. "0" means verified absence of pools.' }, circulatingSupply: { type: ['string', 'null'] }, totalSupply: { type: ['string', 'null'] }, volume24hUsd: { type: ['string', 'null'], description: 'Declared by an external source (see provenance.volume24h); not verified on-chain.' }, priceSource: { type: ['string', 'null'] }, poolId: { type: ['string', 'null'] }, timestamp: { type: ['string', 'null'], format: 'date-time' }, dataConfidence: { enum: ['high', 'medium', 'low', 'none'] }, marketStatus: { enum: ['PRICE_AVAILABLE', 'PRICE_UNAVAILABLE', 'STALE_PRICE', 'LOW_LIQUIDITY', 'PRICE_DISPUTED'] }, provenance: { type: 'object', description: 'Origin of each field, or the reason it is null.' } } },
        TokenList: { type: 'object', required: ['items', 'nextCursor', 'total'], properties: { items: { type: 'array', items: { $ref: '#/components/schemas/TokenSummary' } }, nextCursor: { type: ['string', 'null'] }, total: { type: 'integer' } } },
        NetworkHealth: { type: 'object', required: ['network', 'status', 'timestamp', 'rpc', 'providers'], properties: { network: { enum: ['solana'] }, status: { enum: ['ok', 'degraded', 'unavailable'] }, timestamp: { type: 'string', format: 'date-time' }, rpc: { type: 'object', properties: { state: { enum: ['ok', 'unavailable'] }, finalizedSlot: { type: ['string', 'null'] } } }, pools: { type: 'object' }, index: { type: ['object', 'null'] }, providers: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, health: { type: 'string' } } } } } },
        Section: { type: 'object', required: ['state', 'data', 'source'], properties: { state: { enum: ['ok', 'partial', 'unverified', 'unsupported', 'unavailable', 'error'] }, data: {}, reason: { type: 'string' }, requires: { type: 'string' }, source: { type: ['string', 'null'] }, warnings: { type: 'array', items: { type: 'string' } }, retriable: { type: 'boolean' } } },
        Fact: { type: 'object', description: 'Token Intelligence value with provenance.', required: ['origin', 'value', 'source'], properties: { origin: { enum: ['onchain', 'third-party', 'estimated', 'unavailable'], description: 'onchain = read from the chain; third-party = reported by a configured external source (not verified); estimated = computed by Kiryat (see basis); unavailable = no data (see reason).' }, value: {}, source: { type: ['string', 'null'] }, asOf: { type: ['string', 'null'] }, basis: { type: 'string' }, reason: { type: 'string' }, requires: { type: 'string' }, warnings: { type: 'array', items: { type: 'string' } }, retriable: { type: 'boolean' } } },
        Envelope: { type: 'object', required: ['data', 'meta'], properties: { data: {}, meta: { type: 'object', properties: { generatedAt: { type: 'string', format: 'date-time' }, sources: { type: 'array', items: { type: 'string' } }, availability: { type: 'object', additionalProperties: { type: 'string' } } } } } },
        Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, retriable: { type: 'boolean' } } } } },
      },
      responses: { Error: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
    },
  };
}

const STATUS: Record<string, number> = { unauthorized: 401, forbidden: 403, invalid_address: 400, invalid_hash: 400, invalid_input: 400, not_found: 404, not_configured: 404, unsupported_feature: 501, network_mismatch: 502, upstream_error: 502, upstream_unavailable: 503, rate_limited: 429, timeout: 504, data_inconsistent: 502 };
const SECURITY: Record<string, string> = {
  'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'cross-origin',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
/** IP do cliente a partir de X-Forwarded-For contando da direita (anti-spoof do cabeçalho). */
export const clientIp = (xff: string, hops: number): string => { const parts = xff.split(',').map((x) => x.trim()).filter(Boolean); return parts[parts.length - Math.max(1, hops)] ?? ''; };
const etag = (body: string): string => `"${createHash('sha1').update(body).digest('base64url').slice(0, 22)}"`;

/** Explorador: UI + API pública somente leitura. Sem estado por usuário (o histórico de consultas fica no navegador). */
export class ScanApp {
  private readonly o: ScanAppOptions;
  private readonly now: () => number;
  private readonly hits = new Map<string, { n: number; reset: number }>();
  private readonly inFlight = new Map<string, number>();
  private readonly stats = new Map<string, { count: number; s2xx: number; s3xx: number; s4xx: number; s5xx: number; rateLimited: number; totalMs: number; maxMs: number }>();
  private readonly salt = randomUUID();
  private readonly startedAt: number;
  private server: Server | null = null;

  constructor(o: ScanAppOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.startedAt = this.now();
    for (const k of o.apiKeys ?? []) if (!/^[0-9a-f]{64}$/.test(k.sha256) || !/^[\w.-]{1,40}$/.test(k.id)) throw new Error('apiKeys: cada chave precisa de id simples e sha256 em hexadecimal (64 caracteres)');
  }

  private rate(ip: string, keyLimit?: number): { ok: boolean; limit: number; remaining: number; resetS: number } {
    const base = this.o.rateLimit ?? { limit: 120, windowMs: 60_000 };
    const limit = keyLimit ?? base.limit, windowMs = base.windowMs;
    const t = this.now();
    if (this.hits.size > 10_000) { for (const [k, v] of this.hits) if (v.reset <= t) this.hits.delete(k); while (this.hits.size > 50_000) this.hits.delete(this.hits.keys().next().value as string); }
    let h = this.hits.get(ip);
    if (!h || h.reset <= t) { h = { n: 0, reset: t + windowMs }; this.hits.set(ip, h); }
    h.n++;
    return { ok: h.n <= limit, limit, remaining: Math.max(0, limit - h.n), resetS: Math.ceil((h.reset - t) / 1000) };
  }
  private static err(status: number, code: string, message: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): ScanResponse {
    return { status, headers: { ...SECURITY, 'access-control-allow-origin': '*', 'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8', ...headers }, body: JSON.stringify({ error: { code, message, ...extra } }) };
  }
  private static asset(type: string, body: string, req: ScanRequest, cache = 'public, max-age=300'): ScanResponse {
    const tag = etag(body);
    const h = { ...SECURITY, 'content-type': type, 'cache-control': cache, etag: tag };
    if (req.headers['if-none-match'] === tag) return { status: 304, headers: h, body: '' };
    return { status: 200, headers: h, body };
  }

  /** Invólucro de toda requisição: identificador, simultaneidade por cliente, métricas e log. */
  async handle(req: ScanRequest): Promise<ScanResponse> {
    const started = this.now(), requestId = randomUUID();
    const api = req.url.startsWith('/api/');
    const info: { route: string; key: string | null } = { route: api ? 'unmatched' : 'static', key: null };
    const max = this.o.maxConcurrent ?? 16;
    const cur = this.inFlight.get(req.ip) ?? 0;
    let res: ScanResponse;
    if (api && cur >= max) res = ScanApp.err(429, 'rate_limited', 'too many simultaneous requests', { retriable: true }, { 'retry-after': '1' });
    else {
      if (api) this.inFlight.set(req.ip, cur + 1);
      try { res = await this.route(req, info); }
      finally { if (api) { const n = (this.inFlight.get(req.ip) ?? 1) - 1; if (n <= 0) this.inFlight.delete(req.ip); else this.inFlight.set(req.ip, n); } }
    }
    res.headers['x-request-id'] = requestId;
    if (api) {
      const ms = Math.max(0, this.now() - started);
      const m = this.stats.get(info.route) ?? { count: 0, s2xx: 0, s3xx: 0, s4xx: 0, s5xx: 0, rateLimited: 0, totalMs: 0, maxMs: 0 };
      m.count++; m.totalMs += ms; m.maxMs = Math.max(m.maxMs, ms);
      if (res.status === 429) m.rateLimited++;
      if (res.status >= 500) m.s5xx++; else if (res.status >= 400) m.s4xx++; else if (res.status >= 300) m.s3xx++; else m.s2xx++;
      this.stats.set(info.route, m);
      if (this.o.accessLog) { try { this.o.accessLog({ at: new Date(started).toISOString(), requestId, method: req.method, route: info.route, status: res.status, ms, client: createHash('sha256').update(this.salt + req.ip).digest('hex').slice(0, 12), key: info.key }); } catch { /* o log nunca derruba a resposta */ } }
    }
    return res;
  }
  /** Métricas desde o início do processo. Sem IP, sem chave, sem parâmetros. */
  metrics(): Record<string, unknown> {
    const routes = [...this.stats.entries()].map(([route, m]) => ({ route, ...m, avgMs: m.count ? Math.round(m.totalMs / m.count) : 0 })).sort((a, b) => b.count - a.count);
    const sum = (k: 'count' | 's2xx' | 's3xx' | 's4xx' | 's5xx' | 'rateLimited') => routes.reduce((s, r) => s + r[k], 0);
    return { since: new Date(this.startedAt).toISOString(), uptimeSeconds: Math.round((this.now() - this.startedAt) / 1000), totals: { requests: sum('count'), s2xx: sum('s2xx'), s3xx: sum('s3xx'), s4xx: sum('s4xx'), s5xx: sum('s5xx'), rateLimited: sum('rateLimited') }, activeClients: this.inFlight.size, rateLimitBuckets: this.hits.size, routes };
  }
  /** Chave de API apresentada: null = sem chave; false = chave desconhecida. Comparação em tempo constante sobre o SHA-256. */
  private apiKey(req: ScanRequest): ApiKeyConfig | null | false {
    const raw = req.headers['x-api-key'];
    if (raw === undefined || raw === '') return null;
    if (raw.length > 200) return false;
    const h = createHash('sha256').update(raw).digest();
    let found: ApiKeyConfig | false = false;
    for (const k of this.o.apiKeys ?? []) { const b = Buffer.from(k.sha256, 'hex'); if (b.length === h.length && timingSafeEqual(b, h)) found = k; }
    return found;
  }

  private async route(req: ScanRequest, info: { route: string; key: string | null }): Promise<ScanResponse> {
    let url: URL;
    try { url = new URL(req.url, 'http' + ':' + '//scan.local'); } catch { return ScanApp.err(400, 'invalid_input', 'bad url'); }
    const path = url.pathname;
    if (req.method === 'OPTIONS') return { status: 204, headers: { ...SECURITY, 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'content-type, x-api-key', 'access-control-max-age': '86400' }, body: '' };
    if (req.method !== 'GET' && req.method !== 'HEAD') return ScanApp.err(405, 'method_not_allowed', 'this API is read-only (GET)', {}, { allow: 'GET, HEAD, OPTIONS' });
    if (path.length > 1200 || url.search.length > 6000) return ScanApp.err(414, 'invalid_input', 'path or query too long');
    if (!path.startsWith('/api/')) {
      if (path === '/app.js') return ScanApp.asset('text/javascript; charset=utf-8', APP_JS, req);
      if (path === '/pf-math.js') return ScanApp.asset('text/javascript; charset=utf-8', PF_MATH_JS, req);
      if (path === '/portfolio.js') return ScanApp.asset('text/javascript; charset=utf-8', PORTFOLIO_JS, req);
      if (path === '/mk-math.js') return ScanApp.asset('text/javascript; charset=utf-8', MK_MATH_JS, req);
      if (path === '/wallet-core.js') return ScanApp.asset('text/javascript; charset=utf-8', WALLET_CORE_JS, req);
      if (path === '/wallet.js') return ScanApp.asset('text/javascript; charset=utf-8', WALLET_JS, req);
      if (path === '/registry.js') return ScanApp.asset('text/javascript; charset=utf-8', REGISTRY_JS, req);
      if (path === '/market.js') return ScanApp.asset('text/javascript; charset=utf-8', MARKET_JS, req);
      if (path === '/i18n-pt.js') return ScanApp.asset('text/javascript; charset=utf-8', I18N_JS, req);
      if (path === '/app.css') return ScanApp.asset('text/css; charset=utf-8', APP_CSS, req);
      if (path === '/logo.svg' || path === '/favicon.ico') return ScanApp.asset('image/svg+xml', LOGO_SVG, req, 'public, max-age=86400');
      if (path === '/docs') return ScanApp.asset('text/html; charset=utf-8', docsHtml(openApiSpec(this.o.publicUrl ?? ''), ROUTES), req, 'public, max-age=60');
      if (path === '/robots.txt') return ScanApp.asset('text/plain; charset=utf-8', 'User-agent: *\nAllow: /\nDisallow: /api/\n', req);
      return ScanApp.asset('text/html; charset=utf-8', APP_HTML, req, 'no-cache');
    }
    const key = this.apiKey(req);
    if (key === false) { const bad = this.rate(`badkey:${req.ip}`, 10); return ScanApp.err(bad.ok ? 401 : 429, bad.ok ? 'unauthorized' : 'rate_limited', bad.ok ? 'unknown API key' : 'too many requests', {}, bad.ok ? {} : { 'retry-after': String(bad.resetS) }); }
    if (key) info.key = key.id;
    const rl = key ? this.rate(`key:${key.id}`, key.limit ?? (this.o.rateLimit?.limit ?? 120) * 5) : this.rate(req.ip);
    const rlh = { 'ratelimit-limit': String(rl.limit), 'ratelimit-remaining': String(rl.remaining), 'ratelimit-reset': String(rl.resetS) };
    if (!rl.ok) return ScanApp.err(429, 'rate_limited', 'too many requests', { retriable: true }, { ...rlh, 'retry-after': String(rl.resetS) });
    const sub = path.slice('/api/v1'.length);
    if (!path.startsWith('/api/v1/') && path !== '/api/v1') return ScanApp.err(404, 'not_found', 'unknown API version; use /api/v1', {}, rlh);
    if (sub === '/openapi.json') return { status: 200, headers: { ...SECURITY, 'access-control-allow-origin': '*', 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=300', ...rlh }, body: JSON.stringify(openApiSpec(this.o.publicUrl ?? '')) };
    // Logo validado de um ativo identificado: única rota binária. Os bytes foram conferidos (tipo real, tamanho, hash) na sincronização.
    const lm = /^\/registry\/assets\/([^/]+)\/([^/]+)\/logo$/.exec(sub);
    if (lm) {
      try {
        if (!this.o.registry) throw new ChainIntelError('not_configured', 'registry module is not enabled on this server');
        const l = this.o.registry.logo(decodeURIComponent(lm[1]!), decodeURIComponent(lm[2]!));
        const tag = `"${l.sha256.slice(0, 22)}"`;
        const headers = { ...SECURITY, 'access-control-allow-origin': '*', 'content-type': l.contentType, 'cache-control': 'public, max-age=3600', etag: tag, ...rlh };
        if (req.headers['if-none-match'] === tag) return { status: 304, headers, body: '' };
        return { status: 200, headers, body: '', bytes: l.bytes };
      } catch (e) {
        if (isChainError(e)) return ScanApp.err(STATUS[e.code] ?? 500, e.code, e.message.slice(0, 300), {}, rlh);
        return ScanApp.err(400, 'invalid_input', 'bad request', {}, rlh);
      }
    }
    for (const { r, re } of COMPILED) {
      const m = re.exec(sub);
      if (!m) continue;
      info.route = r.pattern;
      if (r.scope) {
        if (!key) return ScanApp.err(401, 'unauthorized', 'this endpoint requires an API key (header x-api-key)', {}, rlh);
        if (!(key.scopes ?? []).includes(r.scope)) return ScanApp.err(403, 'forbidden', 'this API key does not have the required scope', {}, rlh);
      }
      const p: Record<string, string> = {};
      try { for (const [k, v] of Object.entries(m.groups ?? {})) p[k] = decodeURIComponent(v); } catch { return ScanApp.err(400, 'invalid_input', 'bad percent-encoding', {}, rlh); }
      try {
        const data = await r.run({ p, q: url.searchParams, svc: this.o.service, ...(this.o.portfolio ? { pf: this.o.portfolio } : {}), ...(this.o.monitor ? { mon: this.o.monitor } : {}), ...(this.o.registry ? { reg: this.o.registry } : {}), ...(this.o.tokenIndex ? { ti: this.o.tokenIndex } : {}), ...(this.o.pools ? { pools: this.o.pools } : {}), ...(this.o.price ? { price: this.o.price } : {}), ...(this.o.external ? { ext: this.o.external } : {}), ...(this.o.universal ? { uni: this.o.universal } : {}), ...(this.o.globalPrice ? { gp: this.o.globalPrice } : {}), metrics: () => this.metrics(), ...(this.o.market ? { mk: this.o.market } : {}), ...(this.o.marketMonitor ? { mmon: this.o.marketMonitor } : {}) });
        const body = JSON.stringify({ data, meta: meta(data, p.network) });
        const tag = etag(JSON.stringify(data)); // ETag só do conteúdo: meta.generatedAt muda a cada resposta e anularia o 304
        const headers = { ...SECURITY, 'access-control-allow-origin': '*', 'content-type': 'application/json; charset=utf-8', 'cache-control': r.scope ? 'no-store' : `public, max-age=${r.ttl}`, etag: tag, ...rlh };
        if (req.headers['if-none-match'] === tag) return { status: 304, headers, body: '' };
        return { status: 200, headers, body };
      } catch (e) {
        if (isChainError(e)) return ScanApp.err(STATUS[e.code] ?? 500, e.code, e.message.slice(0, 300), { retriable: e.retriable, ...(e.network ? { network: e.network } : {}) }, rlh);
        return ScanApp.err(500, 'internal_error', 'unexpected error', {}, rlh);
      }
    }
    return ScanApp.err(404, 'not_found', 'unknown endpoint; see /docs', {}, rlh);
  }

  async listen(): Promise<{ host: string; port: number }> {
    const host = this.o.host ?? '127.0.0.1';
    this.server = hardenServer(createServer((rq, rs) => {
      const ip = (this.o.trustProxy ? clientIp(String(rq.headers['x-forwarded-for'] ?? ''), this.o.proxyHops ?? 1) : '') || rq.socket.remoteAddress || 'unknown';
      const headers: Record<string, string | undefined> = {};
      for (const [k, v] of Object.entries(rq.headers)) headers[k] = Array.isArray(v) ? v[0] : v;
      this.handle({ method: rq.method ?? 'GET', url: rq.url ?? '/', headers, ip }).then((r) => { rs.writeHead(r.status, r.headers); rs.end(rq.method === 'HEAD' ? undefined : (r.bytes ?? r.body)); }, () => { rs.writeHead(500); rs.end(); });
    }));
    this.server.requestTimeout = 30_000;
    this.server.headersTimeout = 10_000;
    await new Promise<void>((res, rej) => { this.server!.once('error', rej); this.server!.listen(this.o.port ?? 8080, host, res); });
    const a = this.server.address();
    return { host, port: typeof a === 'object' && a ? a.port : (this.o.port ?? 8080) };
  }
  close(): Promise<void> {
    return new Promise((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}

/** Resume fontes e disponibilidade de cada seção para o consumidor da API. */
function meta(data: unknown, network?: string): Record<string, unknown> {
  const availability: Record<string, string> = {};
  const sources = new Set<string>();
  const o = data as Record<string, unknown> | null;
  if (o && typeof o === 'object' && typeof o.state === 'string' && typeof o.source === 'string' && typeof o.domain === 'string') { availability.result = o.state; sources.add(o.source); }
  if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) {
    const s = v as { state?: unknown; source?: unknown } | null;
    if (s && typeof s === 'object' && typeof s.state === 'string' && 'source' in s) { availability[k] = s.state; if (typeof s.source === 'string') sources.add(s.source); }
    else if (s && typeof s === 'object') {
      const f = s as { origin?: unknown; source?: unknown };
      if (typeof f.origin === 'string' && 'value' in s) { availability[k] = f.origin; if (typeof f.source === 'string') sources.add(f.source); }
      else for (const [kk, vv] of Object.entries(s)) {
        const g = vv as { origin?: unknown; source?: unknown } | null;
        if (g && typeof g === 'object' && typeof g.origin === 'string') { availability[`${k}.${kk}`] = g.origin; if (typeof g.source === 'string') sources.add(g.source); }
        else if (g && typeof g === 'object' && typeof (g as { state?: unknown }).state === 'string' && typeof (g as { domain?: unknown }).domain === 'string') { availability[`${k}.${kk}`] = (g as { state: string }).state; if (typeof g.source === 'string') sources.add(g.source); }
      }
    }
  }
  return { generatedAt: new Date().toISOString(), ...(network ? { network } : {}), sources: [...sources], availability };
}
