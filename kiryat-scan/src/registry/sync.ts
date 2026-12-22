import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { ChainIntelError } from '../model/errors.ts';
import type { Token } from '../model/types.ts';
import type { ScanBackend } from '../scan/index.ts';
import { IdentUnavailable, type IdentReadClient } from './ident-client.ts';
import { isFeedItem, isKutrNetwork, type FeedItem, type KutrNetwork } from './kutr.ts';

/**
 * CAMADA DE SINCRONIZAÇÃO Kiryat Ident → Kiryat Scan.
 *
 * O Scan lê o registro oficial de identidade e, para cada ativo, vai à Solana conferir por conta própria: o mint existe?
 * é mesmo um token? de qual programa? qual nome, símbolo, decimais e metadados estão na rede? Só depois disso o ativo é
 * mostrado como identificado. Três regras que este módulo nunca quebra:
 *   1. nada do Ident é copiado sem validação — item fora do contrato ou mint que não confere fica de fora ou UNVERIFIED;
 *   2. dado da rede e dado do Ident ficam em campos separados, cada um com a sua origem; um nunca sobrescreve o outro;
 *   3. falha (Ident ou rede fora do ar) não apaga nem rebaixa o que já foi conferido: o último estado fica, marcado como antigo.
 * Somente leitura: não escreve no Ident nem na blockchain.
 */
export const SCAN_STATUSES = ['IDENTIFIED', 'INDEXED', 'VERIFIED_BY_KIRYAT', 'UNVERIFIED', 'SUSPENDED'] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];
export const STATUS_INFO: Record<ScanStatus, { meaning: string }> = {
  IDENTIFIED: { meaning: 'Identity registered in Kiryat Ident and the mint was validated on-chain by Kiryat Scan. The identity has NOT been verified.' },
  INDEXED: { meaning: 'Kiryat Scan reads this asset on-chain. No identity is registered for it.' },
  VERIFIED_BY_KIRYAT: { meaning: 'Identity verified by Kiryat Ident and the mint was validated on-chain by Kiryat Scan.' },
  UNVERIFIED: { meaning: 'An identity record exists but could not be confirmed: on-chain validation failed or is not possible, or the record is no longer listed.' },
  SUSPENDED: { meaning: 'Identity suspended or revoked by Kiryat Ident.' },
};
/** Vai junto de toda resposta que possa trazer VERIFIED_BY_KIRYAT. */
export const VERIFICATION_DISCLAIMER = 'VERIFIED_BY_KIRYAT is a verification performed by Kiryat itself (Kiryat Ident). It is not a certification, audit, endorsement or guarantee by any third party, regulator or exchange, and it says nothing about the value, safety or backing of the asset.';

export interface OnchainObservation {
  source: 'onchain';
  tokenProgram: string | null;
  standard: string;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  supplyRaw: string | null;
  metadataUri: string | null;
  metadataSource: string | null;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  slot: string | null;
  observedAt: string;
}
export interface IdentitySnapshot {
  source: 'kiryat-ident';
  /** false quando o ativo deixou de aparecer na listagem do Ident. */
  listed: boolean;
  revision: string;
  name: string | null;
  symbol: string | null;
  decimals: number | null;
  tokenProgram: string | null;
  /** Estado da verificação de identidade no Ident (pending_verification, verified, suspended, revoked). */
  verification: string;
  statusReason: string | null;
  issuer: FeedItem['identity']['issuer'];
  website: string | null;
  logo: { uri: string; sha256: string | null } | null;
  registeredAt: string | null;
  creationSignature: string | null;
  fetchedAt: string;
}
export type ValidationState = 'valid' | 'mismatch' | 'not_found' | 'not_a_token' | 'unavailable' | 'unsupported_network';
export interface Validation { state: ValidationState; problems: string[]; checkedAt: string }
export interface FieldComparison { field: string; onchain: string | number | null; ident: string | number | null; match: boolean | null }
export interface RelatedAddress { role: string; address: string; origin: 'onchain' | 'kiryat-ident'; verified: boolean | null; label: string | null }
export type LogoState =
  | { state: 'ok'; origin: 'kiryat-ident' | 'onchain-metadata'; uri: string; sha256: string; contentType: string; size: number; /** Caminho, neste Scan, que serve a imagem já validada. */ path: string; checkedAt: string }
  | { state: 'unavailable'; reason: string; uri: string | null; checkedAt: string };
export interface HistoryEntry { at: string; origin: 'onchain' | 'kiryat-ident' | 'kiryat-scan'; field: string; from: string | number | boolean | null; to: string | number | boolean | null }
export interface IdentifiedAsset {
  assetId: string;
  network: KutrNetwork;
  mintAddress: string;
  status: ScanStatus;
  reasons: string[];
  identity: IdentitySnapshot;
  /** Última leitura da rede feita pelo Scan. `null` = nunca foi possível ler. */
  onchain: OnchainObservation | null;
  /** true quando a última tentativa de ler a rede falhou e `onchain` é de uma sincronização anterior. */
  onchainStale: boolean;
  validation: Validation;
  comparison: FieldComparison[];
  related: RelatedAddress[];
  logo: LogoState;
  /** sha256 do JSON de metadados apontado pela rede, quando foi possível baixá-lo. */
  metadataContentSha256: string | null;
  history: HistoryEntry[];
  firstSyncedAt: string;
  lastSyncedAt: string;
}
export interface RegistrySyncRun { startedAt: string; finishedAt: string; ok: boolean; listed: number; synced: number; rejected: { assetId: string | null; reason: string }[]; delisted: number; changes: number; error: string | null }
export interface RegistrySyncState { version: 1; assets: Record<string, IdentifiedAsset>; lastRun: RegistrySyncRun | null; lastOkAt: string | null; /** Imagens validadas, por sha256. Ficam fora dos ativos para não inflar as respostas. */ logos?: Record<string, { contentType: string; base64: string }> }

export interface RegistrySyncStore { load(): RegistrySyncState | null; save(state: RegistrySyncState): void }
export class MemoryRegistryStore implements RegistrySyncStore {
  private state: RegistrySyncState | null = null;
  load(): RegistrySyncState | null { return this.state ? (JSON.parse(JSON.stringify(this.state)) as RegistrySyncState) : null; }
  save(state: RegistrySyncState): void { this.state = JSON.parse(JSON.stringify(state)) as RegistrySyncState; }
}
/** Arquivo JSON com gravação atômica (grava em arquivo temporário e renomeia). Arquivo ilegível é ignorado, nunca "consertado". */
export class FileRegistryStore implements RegistrySyncStore {
  private readonly file: string;
  constructor(file: string) { this.file = file; }
  load(): RegistrySyncState | null {
    if (!existsSync(this.file)) return null;
    try { const s = JSON.parse(readFileSync(this.file, 'utf8')) as RegistrySyncState; return s && s.version === 1 && typeof s.assets === 'object' ? s : null; } catch { return null; }
  }
  save(state: RegistrySyncState): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state));
    renameSync(tmp, this.file);
  }
}

/** Busca de arquivos externos (JSON de metadados, logo). Vem da borda de configuração, com a sua própria lista de hosts permitidos. */
export interface RemoteFile { bytes: Uint8Array }
export interface AssetFileSource { fetch(uri: string, o: { maxBytes: number }): Promise<RemoteFile | null> }

export interface RegistrySyncOptions {
  ident: IdentReadClient;
  backend: Pick<ScanBackend, 'normalizeAddress' | 'listNetworks' | 'getToken'>;
  store?: RegistrySyncStore;
  files?: AssetFileSource;
  now?: () => number;
  historyLimit?: number;
  maxPages?: number;
}

const MAX_LOGO_BYTES = 512 * 1024;
const MAX_METADATA_BYTES = 64 * 1024;
const norm = (s: string | null | undefined): string => (s ?? '').replace(/\0+$/g, '').trim();
const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const sOrNull = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Tipo da imagem pelos primeiros bytes (o cabeçalho HTTP não é confiável). SVG e qualquer outro formato são recusados. */
export function imageType(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

/** O que a rede diz sobre o mint, extraído da leitura do adaptador. */
export function observe(t: Token, at: string): OnchainObservation {
  const native = obj(t.native);
  const value = obj(native.value);
  const info = obj(obj(obj(value.data).parsed).info);
  const md = obj(native.metadata);
  let uri = sOrNull(md.uri);
  let mdSource = sOrNull(md.source);
  for (const ext of Array.isArray(info.extensions) ? info.extensions : []) {
    if (obj(ext).extension === 'tokenMetadata') { const u = sOrNull(obj(obj(ext).state).uri); if (u) { uri = u; mdSource = 'token-2022-metadata-extension'; } }
  }
  const slot = obj(native.context).slot;
  return {
    source: 'onchain', tokenProgram: sOrNull(value.owner), standard: t.standard, name: t.name === null ? null : norm(t.name) || null, symbol: t.symbol === null ? null : norm(t.symbol) || null, decimals: t.decimals,
    supplyRaw: t.totalSupply?.raw ?? null, metadataUri: uri ? norm(uri) || null : null, metadataSource: mdSource,
    mintAuthority: sOrNull(info.mintAuthority), freezeAuthority: sOrNull(info.freezeAuthority), slot: slot === undefined || slot === null ? null : String(slot), observedAt: at,
  };
}

export class RegistrySync {
  private readonly o: RegistrySyncOptions;
  private readonly store: RegistrySyncStore;
  private readonly now: () => number;
  private state: RegistrySyncState;
  private running: Promise<RegistrySyncRun> | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Ativos que o Ident acabou de dizer que NÃO têm identidade: evita repetir a pergunta a cada visita pública. */
  private readonly misses = new Map<string, number>();

  constructor(o: RegistrySyncOptions) {
    this.o = o;
    this.store = o.store ?? new MemoryRegistryStore();
    this.now = o.now ?? Date.now;
    this.state = this.store.load() ?? { version: 1, assets: {}, lastRun: null, lastOkAt: null };
  }

  private iso(): string { return new Date(this.now()).toISOString(); }
  private reads(network: string): boolean { return this.o.backend.listNetworks().some((n) => n.descriptor.networkId === network && n.configured); }

  get lastRun(): RegistrySyncRun | null { return this.state.lastRun; }
  /** Situação da fonte de identidade: `stale` = a última sincronização falhou e o que está guardado é de antes. */
  get source(): { state: 'ok' | 'stale' | 'never_synced'; lastOkAt: string | null; lastError: string | null } {
    const r = this.state.lastRun;
    return { state: !r ? 'never_synced' : r.ok ? 'ok' : 'stale', lastOkAt: this.state.lastOkAt, lastError: r && !r.ok ? r.error : null };
  }
  get(assetId: string): IdentifiedAsset | null { return this.state.assets[assetId] ?? null; }
  list(f: { status?: string; network?: string } = {}): IdentifiedAsset[] {
    return Object.values(this.state.assets).filter((a) => (!f.status || a.status === f.status) && (!f.network || a.network === f.network)).sort((a, b) => (a.assetId < b.assetId ? -1 : 1));
  }

  /** Imagem validada do ativo (bytes conferidos na sincronização), ou `null`. */
  logo(assetId: string): { contentType: string; bytes: Uint8Array; sha256: string } | null {
    const l = this.state.assets[assetId]?.logo;
    const blob = l?.state === 'ok' ? this.state.logos?.[l.sha256] : undefined;
    return l?.state === 'ok' && blob ? { contentType: blob.contentType, bytes: Buffer.from(blob.base64, 'base64'), sha256: l.sha256 } : null;
  }
  /** Grava o estado, descartando imagens que nenhum ativo usa mais. */
  private persist(): void {
    const used = new Set(Object.values(this.state.assets).map((a) => (a.logo.state === 'ok' ? a.logo.sha256 : '')));
    for (const k of Object.keys(this.state.logos ?? {})) if (!used.has(k)) delete this.state.logos![k];
    this.store.save(this.state);
  }

  /** Sincroniza periodicamente (servidor residente). Em ambiente sem processo residente use `ensureFresh`. */
  start(intervalMs: number): void {
    if (this.timer) return;
    void this.syncOnce().catch(() => undefined);
    this.timer = setInterval(() => { void this.syncOnce().catch(() => undefined); }, Math.max(5_000, intervalMs));
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Sincroniza se a última rodada for mais antiga que `maxAgeMs` (ou nunca tiver ocorrido). */
  async ensureFresh(maxAgeMs: number): Promise<void> {
    const r = this.state.lastRun;
    if (r && this.now() - Date.parse(r.finishedAt) < maxAgeMs) return;
    await this.syncOnce();
  }

  /** Uma rodada completa. Chamadas simultâneas compartilham a mesma rodada. */
  syncOnce(): Promise<RegistrySyncRun> {
    if (!this.running) this.running = this.run().finally(() => { this.running = null; });
    return this.running;
  }

  private async run(): Promise<RegistrySyncRun> {
    const startedAt = this.iso();
    const rejected: RegistrySyncRun['rejected'] = [];
    const items: FeedItem[] = [];
    let listed = 0;
    try {
      let cursor: string | null = null;
      for (let page = 0; page < (this.o.maxPages ?? 200); page++) {
        const r = await this.o.ident.listAssets(cursor);
        for (const raw of r.items) {
          listed++;
          const v = this.accept(raw);
          if (typeof v === 'string') rejected.push({ assetId: sOrNull(obj(raw).assetId)?.slice(0, 120) ?? null, reason: v }); else items.push(v);
        }
        cursor = r.nextCursor;
        if (!cursor) break;
      }
    } catch (e) {
      // Ident fora do ar ou respondendo fora do contrato: NADA do que já foi sincronizado é alterado.
      const run: RegistrySyncRun = { startedAt, finishedAt: this.iso(), ok: false, listed, synced: 0, rejected, delisted: 0, changes: 0, error: e instanceof IdentUnavailable ? e.code : 'sync_failed' };
      this.state.lastRun = run;
      this.persist();
      return run;
    }
    let changes = 0;
    const seen = new Set<string>();
    for (const item of items) {
      seen.add(item.assetId);
      const prev = this.state.assets[item.assetId] ?? null;
      const next = await this.reconcile(prev, item);
      changes += next.history.length - (prev?.history.length ?? 0) > 0 || !prev ? 1 : 0;
      this.state.assets[item.assetId] = next;
    }
    // Sumiu da listagem oficial: continua guardado (com histórico), mas deixa de contar como identificado.
    let delisted = 0;
    for (const a of Object.values(this.state.assets)) {
      if (seen.has(a.assetId) || !a.identity.listed) continue;
      const at = this.iso();
      a.identity = { ...a.identity, listed: false, fetchedAt: at };
      this.push(a, { at, origin: 'kiryat-ident', field: 'listed', from: true, to: false });
      this.setStatus(a, 'UNVERIFIED', ['not_listed_in_registry'], at);
      a.lastSyncedAt = at;
      delisted++; changes++;
    }
    const run: RegistrySyncRun = { startedAt, finishedAt: this.iso(), ok: true, listed, synced: items.length, rejected, delisted, changes, error: null };
    this.state.lastRun = run;
    this.state.lastOkAt = run.finishedAt;
    this.persist();
    return run;
  }

  /** Confere um item da listagem contra o contrato e a forma do endereço. Devolve o item ou o motivo da recusa. */
  private accept(raw: unknown): FeedItem | string {
    if (!isFeedItem(raw)) return 'outside_registry_contract';
    const network = raw.asset.network;
    if (!isKutrNetwork(network)) return 'unknown_network';
    let canonical: string;
    try { canonical = this.o.backend.normalizeAddress('solana', raw.asset.mintAddress).canonical; } catch { return 'invalid_mint_address'; }
    if (canonical !== raw.asset.mintAddress || raw.assetId !== `${network}:${canonical}`) return 'asset_id_does_not_match_mint';
    return raw;
  }

  /**
   * Atualiza UM ativo sob demanda (página do token). Devolve o estado guardado quando ainda é recente, quando o Ident não
   * responde, ou `null` quando o Ident afirma que não há identidade registrada.
   */
  async refreshAsset(network: KutrNetwork, mintAddress: string, maxAgeMs = 60_000): Promise<IdentifiedAsset | null> {
    const assetId = `${network}:${mintAddress}`;
    const prev = this.state.assets[assetId] ?? null;
    if (prev && this.now() - Date.parse(prev.lastSyncedAt) < maxAgeMs) return prev;
    const missedAt = this.misses.get(assetId);
    if (!prev && missedAt !== undefined && this.now() - missedAt < maxAgeMs) return null;
    let item: FeedItem | null;
    try { item = await this.o.ident.getIdentity(network, mintAddress); } catch { return prev; }
    if (!item) {
      if (this.misses.size >= 5000) this.misses.clear();
      this.misses.set(assetId, this.now());
      return prev && !prev.identity.listed ? prev : null;
    }
    this.misses.delete(assetId);
    if (typeof this.accept(item) === 'string') return prev;
    const next = await this.reconcile(prev, item);
    this.state.assets[assetId] = next;
    this.persist();
    return next;
  }

  private push(a: IdentifiedAsset, e: HistoryEntry): void {
    a.history.push(e);
    const max = this.o.historyLimit ?? 100;
    if (a.history.length > max) a.history.splice(0, a.history.length - max);
  }
  private setStatus(a: IdentifiedAsset, status: ScanStatus, reasons: string[], at: string): void {
    if (a.status !== status) this.push(a, { at, origin: 'kiryat-scan', field: 'status', from: a.status, to: status });
    a.status = status;
    a.reasons = reasons;
  }

  private async reconcile(prev: IdentifiedAsset | null, item: FeedItem): Promise<IdentifiedAsset> {
    const at = this.iso();
    const rec = item.asset;
    const network = rec.network as KutrNetwork;
    const reg = obj(rec.status.identityRegistration);
    const identity: IdentitySnapshot = {
      source: 'kiryat-ident', listed: true, revision: item.revision,
      name: sOrNull(rec.name), symbol: sOrNull(rec.symbol), decimals: typeof rec.decimals === 'number' ? rec.decimals : null, tokenProgram: sOrNull(rec.tokenProgram),
      verification: rec.status.identityVerification!.state, statusReason: item.identity.statusReason,
      issuer: item.identity.issuer, website: item.identity.website, logo: item.identity.logo,
      registeredAt: sOrNull(reg.registeredAt), creationSignature: sOrNull(rec.creationSignature), fetchedAt: at,
    };

    // ---- a rede, lida pelo próprio Scan ----
    let onchain = prev?.onchain ?? null;
    let onchainStale = false;
    let vstate: ValidationState;
    const problems: string[] = [];
    if (!this.reads(network)) { vstate = 'unsupported_network'; problems.push(`this Scan instance does not read the network "${network}"`); }
    else {
      try {
        onchain = observe(await this.o.backend.getToken(network, rec.mintAddress), at);
        vstate = 'valid';
      } catch (e) {
        const code = e instanceof ChainIntelError ? e.code : 'read_failed';
        if (code === 'not_found') { vstate = 'not_found'; onchain = null; problems.push('no account at this address on the network'); }
        else if (code === 'invalid_input' || code === 'invalid_address') { vstate = 'not_a_token'; onchain = null; problems.push('the account at this address is not a token mint'); }
        else { vstate = 'unavailable'; onchainStale = onchain !== null; problems.push(`on-chain read failed (${code})`); }
      }
    }

    // ---- comparação campo a campo: cada lado com a sua origem; divergência nunca é corrigida em silêncio ----
    const comparison: FieldComparison[] = [];
    if (onchain) {
      const cmp = (field: string, a: string | number | null, b: string | number | null, strict: boolean): void => {
        const match = a === null || b === null ? null : typeof a === 'number' || typeof b === 'number' ? a === b : norm(String(a)) === norm(String(b));
        comparison.push({ field, onchain: a, ident: b, match });
        if (vstate === 'valid' && (match === false || (strict && match === null))) problems.push(`${field}: on-chain "${a}" differs from identity record "${b}"`);
      };
      cmp('decimals', onchain.decimals, identity.decimals, true);
      cmp('name', onchain.name, identity.name, false);
      cmp('symbol', onchain.symbol, identity.symbol, false);
      cmp('tokenProgram', onchain.tokenProgram, identity.tokenProgram, false);
      if (vstate === 'valid' && problems.length) vstate = 'mismatch';
    }
    const validation: Validation = { state: vstate, problems, checkedAt: at };

    const next: IdentifiedAsset = {
      assetId: item.assetId, network, mintAddress: rec.mintAddress,
      status: prev?.status ?? 'UNVERIFIED', reasons: prev?.reasons ?? [],
      identity, onchain, onchainStale, validation, comparison,
      related: this.related(onchain, item),
      logo: prev?.logo ?? { state: 'unavailable', reason: 'not_checked', uri: null, checkedAt: at },
      metadataContentSha256: prev?.metadataContentSha256 ?? null,
      history: prev ? [...prev.history] : [],
      firstSyncedAt: prev?.firstSyncedAt ?? at, lastSyncedAt: at,
    };

    // ---- histórico: o que mudou, e de onde veio a mudança ----
    if (prev) {
      const diff = (origin: HistoryEntry['origin'], field: string, from: HistoryEntry['from'], to: HistoryEntry['to']): void => { if (from !== to) this.push(next, { at, origin, field, from, to }); };
      // Só compara a rede quando houve leitura NOVA: falha de leitura não é "mudança".
      if (prev.onchain && onchain && !onchainStale && vstate !== 'unsupported_network') for (const f of ['name', 'symbol', 'decimals', 'metadataUri', 'tokenProgram', 'mintAuthority', 'freezeAuthority'] as const) diff('onchain', f, prev.onchain[f], onchain[f]);
      const pi = prev.identity;
      diff('kiryat-ident', 'listed', pi.listed, true);
      diff('kiryat-ident', 'name', pi.name, identity.name);
      diff('kiryat-ident', 'symbol', pi.symbol, identity.symbol);
      diff('kiryat-ident', 'verification', pi.verification, identity.verification);
      diff('kiryat-ident', 'issuer.id', pi.issuer?.id ?? null, identity.issuer?.id ?? null);
      diff('kiryat-ident', 'issuer.name', pi.issuer?.name ?? null, identity.issuer?.name ?? null);
      diff('kiryat-ident', 'issuer.verification', pi.issuer?.verification ?? null, identity.issuer?.verification ?? null);
      diff('kiryat-ident', 'website', pi.website, identity.website);
      diff('kiryat-ident', 'logo.uri', pi.logo?.uri ?? null, identity.logo?.uri ?? null);
      if (prev.validation.state !== vstate && vstate !== 'unavailable' && prev.validation.state !== 'unavailable') diff('kiryat-scan', 'validation', prev.validation.state, vstate);
    }

    await this.files(next, prev, at);

    // ---- status ----
    let status: ScanStatus;
    let reasons: string[];
    if (identity.verification === 'suspended' || identity.verification === 'revoked') { status = 'SUSPENDED'; reasons = [`identity_${identity.verification}`]; }
    else if (vstate === 'unavailable') { status = prev?.status ?? 'UNVERIFIED'; reasons = prev ? [...prev.reasons.filter((r) => r !== 'onchain_validation_stale'), 'onchain_validation_stale'] : ['onchain_validation_pending']; }
    else if (vstate !== 'valid') { status = 'UNVERIFIED'; reasons = [`onchain_${vstate}`]; }
    else if (identity.verification === 'verified') { status = 'VERIFIED_BY_KIRYAT'; reasons = []; }
    else { status = 'IDENTIFIED'; reasons = ['identity_not_verified']; }
    if (!prev) { next.status = status; next.reasons = reasons; this.push(next, { at, origin: 'kiryat-scan', field: 'status', from: null, to: status }); }
    else this.setStatus(next, status, reasons, at);
    return next;
  }

  private related(onchain: OnchainObservation | null, item: FeedItem): RelatedAddress[] {
    const out: RelatedAddress[] = [];
    const add = (role: string, address: unknown, origin: RelatedAddress['origin'], verified: boolean | null = null, label: string | null = null): void => {
      if (typeof address !== 'string' || !address || out.some((x) => x.role === role && x.address === address && x.origin === origin)) return;
      out.push({ role, address, origin, verified, label });
    };
    if (onchain) { add('tokenProgram', onchain.tokenProgram, 'onchain'); add('mintAuthority', onchain.mintAuthority, 'onchain'); add('freezeAuthority', onchain.freezeAuthority, 'onchain'); }
    const r = item.asset as Record<string, unknown>;
    const auth = obj(r.authorities);
    add('creator', obj(r.creator).wallet, 'kiryat-ident');
    add('program', r.programId, 'kiryat-ident');
    add('pool', r.poolAddress, 'kiryat-ident');
    add('vault', r.vaultAddress, 'kiryat-ident');
    add('quoteVault', r.quoteVaultAddress, 'kiryat-ident');
    add('updateAuthority', auth.update, 'kiryat-ident');
    add('poolAuthority', auth.poolAuthority, 'kiryat-ident');
    add('programUpgradeAuthority', auth.programUpgrade, 'kiryat-ident');
    for (const a of item.identity.addresses) add(a.role, a.address, 'kiryat-ident', a.verified === true, a.label ?? null);
    return out.slice(0, 40);
  }

  /** JSON de metadados e logo. Só com fonte de arquivos configurada; tudo é conferido (tamanho, tipo real, hash). */
  private async files(next: IdentifiedAsset, prev: IdentifiedAsset | null, at: string): Promise<void> {
    const src = this.o.files;
    const identLogo = next.identity.logo;
    const mdUri = next.onchain?.metadataUri ?? null;
    if (!src) { next.logo = { state: 'unavailable', reason: 'file_source_not_configured', uri: identLogo?.uri ?? null, checkedAt: at }; return; }

    // 1) conteúdo do JSON apontado pela rede: detecta troca de conteúdo mesmo quando o endereço não muda
    let mdImage: string | null = null;
    if (mdUri && !next.onchainStale) {
      try {
        const f = await src.fetch(mdUri, { maxBytes: MAX_METADATA_BYTES });
        if (f) {
          const hash = sha256(f.bytes);
          if (prev?.metadataContentSha256 && prev.metadataContentSha256 !== hash && prev.onchain?.metadataUri === mdUri) this.push(next, { at, origin: 'onchain', field: 'metadataContent', from: prev.metadataContentSha256, to: hash });
          next.metadataContentSha256 = hash;
          const j = obj(JSON.parse(Buffer.from(f.bytes).toString('utf8')));
          mdImage = sOrNull(j.image);
        }
      } catch { /* JSON ausente, grande demais ou inválido: segue sem ele */ }
    } else if (!mdUri) next.metadataContentSha256 = null;

    // 2) logo: primeiro o declarado no Ident (com hash, quando houver), depois o do JSON on-chain — a origem fica registrada
    const candidates: { origin: 'kiryat-ident' | 'onchain-metadata'; uri: string; expect: string | null }[] = [];
    if (identLogo) candidates.push({ origin: 'kiryat-ident', uri: identLogo.uri, expect: identLogo.sha256 });
    if (mdImage) candidates.push({ origin: 'onchain-metadata', uri: mdImage, expect: null });
    if (!candidates.length) { next.logo = { state: 'unavailable', reason: 'no_logo_declared', uri: null, checkedAt: at }; return; }
    let reason = 'logo_unavailable';
    for (const c of candidates) {
      if (prev?.logo.state === 'ok' && prev.logo.uri === c.uri && prev.logo.origin === c.origin && (!c.expect || c.expect === prev.logo.sha256) && this.state.logos?.[prev.logo.sha256]) { next.logo = prev.logo; return; }
      try {
        const f = await src.fetch(c.uri, { maxBytes: MAX_LOGO_BYTES });
        if (!f) { reason = 'host_not_allowed_or_unreachable'; continue; }
        const type = imageType(f.bytes);
        if (!type) { reason = 'not_an_accepted_image'; continue; }
        const hash = sha256(f.bytes);
        if (c.expect && c.expect.toLowerCase() !== hash) { reason = 'logo_hash_mismatch'; continue; }
        (this.state.logos ??= {})[hash] = { contentType: type, base64: Buffer.from(f.bytes).toString('base64') };
        next.logo = { state: 'ok', origin: c.origin, uri: c.uri, sha256: hash, contentType: type, size: f.bytes.length, path: `/api/v1/registry/assets/${next.network}/${next.mintAddress}/logo?v=${hash.slice(0, 16)}`, checkedAt: at };
        if (prev?.logo.state === 'ok' && prev.logo.sha256 !== hash) this.push(next, { at, origin: c.origin === 'kiryat-ident' ? 'kiryat-ident' : 'onchain', field: 'logo', from: prev.logo.sha256, to: hash });
        return;
      } catch { reason = 'logo_fetch_failed'; }
    }
    next.logo = { state: 'unavailable', reason, uri: candidates[0]!.uri, checkedAt: at };
  }
}
