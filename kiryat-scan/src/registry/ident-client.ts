import { randomBytes } from 'node:crypto';
import { FEED_SCHEMA, isAssetRecord, isFeedItem, type AssetRecord, type FeedItem, type KutrNetwork } from './kutr.ts';

/**
 * Cliente SOMENTE LEITURA do Kiryat Ident (OAuth 2.0 client credentials, assertiva JWT EdDSA).
 * Só faz GET no registro: o Scan não cadastra, não altera e não verifica nada no Ident.
 *
 * Este módulo NUNCA vê material de chave. Ele recebe um assinador de assertivas pronto (`AssertionSigner`), criado na
 * borda de configuração (scripts/) — o mesmo lugar onde as credenciais dos provedores de RPC já são carregadas. A
 * biblioteca continua sem chaves e sem qualquer capacidade de escrita na blockchain (regra permanente 10).
 */
export class IdentUnavailable extends Error {
  readonly code: string;
  readonly status: number | null;
  constructor(code: string, message: string, status: number | null) {
    super(message);
    this.name = 'IdentUnavailable';
    this.code = code;
    this.status = status;
  }
}
/** Assina a entrada `cabeçalho.corpo` de uma assertiva JWT e devolve a assinatura em base64url. `keyId` identifica a chave pública cadastrada no Ident. */
export interface AssertionSigner { keyId: string; signAssertion(signingInput: string): string }
export interface IdentReadClientOptions { baseUrl: string; clientId: string; signer: AssertionSigner; fetchFn?: typeof fetch; now?: () => number; timeoutMs?: number }

const b64u = (b: Buffer | string): string => Buffer.from(b).toString('base64url');

export class IdentReadClient {
  private readonly base: string;
  private readonly clientId: string;
  private readonly signer: AssertionSigner;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(o: IdentReadClientOptions) {
    this.base = o.baseUrl.replace(/\/+$/, '');
    this.clientId = o.clientId;
    this.signer = o.signer;
    this.fetchFn = o.fetchFn ?? fetch;
    this.now = o.now ?? Date.now;
    this.timeoutMs = o.timeoutMs ?? 6000;
  }
  get keyId(): string { return this.signer.keyId; }

  private async http(url: string, init: RequestInit): Promise<{ status: number; json: unknown }> {
    let res: Response;
    try { res = await this.fetchFn(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) }); }
    catch { throw new IdentUnavailable('ident_unreachable', 'identity service unreachable', null); }
    let json: unknown = null;
    try { json = await res.json(); } catch { json = null; }
    return { status: res.status, json };
  }
  private async accessToken(force: boolean): Promise<string> {
    if (!force && this.token && this.token.expiresAt - 30_000 > this.now()) return this.token.value;
    const iat = Math.floor(this.now() / 1000);
    const head = b64u(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: this.signer.keyId }));
    const body = b64u(JSON.stringify({ iss: this.clientId, sub: this.clientId, aud: `${this.base}/oauth/token`, iat, exp: iat + 60, jti: randomBytes(16).toString('hex') }));
    const assertion = `${head}.${body}.${this.signer.signAssertion(`${head}.${body}`)}`;
    const form = new URLSearchParams({ grant_type: 'client_credentials', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: assertion });
    const r = await this.http(`${this.base}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form.toString() });
    const j = r.json as { access_token?: unknown; expires_in?: unknown } | null;
    if (r.status !== 200 || typeof j?.access_token !== 'string') throw new IdentUnavailable('ident_auth_failed', 'identity service refused the service credential', r.status);
    this.token = { value: j.access_token, expiresAt: this.now() + Number(j.expires_in ?? 0) * 1000 };
    return this.token.value;
  }

  /** GET autenticado. Token vencido entre a emissão e o uso: pede outro UMA vez. */
  private async get(path: string): Promise<{ status: number; json: unknown; code: string | null }> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(attempt > 0);
      const r = await this.http(`${this.base}/api/v1/service${path}`, { method: 'GET', headers: { authorization: `Bearer ${token}` } });
      if (r.status === 401 && attempt === 0) continue;
      const code = (r.json as { error?: { code?: unknown } } | null)?.error?.code;
      return { ...r, code: typeof code === 'string' ? code : null };
    }
  }
  private static refused(r: { status: number; code: string | null }): IdentUnavailable {
    return new IdentUnavailable(r.code ? r.code.toLowerCase() : `ident_http_${r.status}`, 'identity service refused the request', r.status);
  }

  /** Registro canônico do ativo; `null` quando o Ident não tem identidade registrada para ele. */
  async getAsset(network: KutrNetwork, mintAddress: string): Promise<AssetRecord | null> {
    const r = await this.get(`/registry/assets/${network}/${encodeURIComponent(mintAddress)}`);
    if (r.status === 404 && r.code === 'ASSET_NOT_REGISTERED') return null;
    if (r.status !== 200) throw IdentReadClient.refused(r);
    if (!isAssetRecord(r.json, `${network}:${mintAddress}`)) throw new IdentUnavailable('ident_contract_violation', 'identity service answered outside the registry contract', r.status);
    return r.json;
  }

  /** Perfil de identidade de UM ativo (registro + emissor + revisão); `null` quando não há identidade registrada. */
  async getIdentity(network: KutrNetwork, mintAddress: string): Promise<FeedItem | null> {
    const r = await this.get(`/registry/assets/${network}/${encodeURIComponent(mintAddress)}/identity`);
    if (r.status === 404 && r.code === 'ASSET_NOT_REGISTERED') return null;
    if (r.status !== 200) throw IdentReadClient.refused(r);
    if (!isFeedItem(r.json) || r.json.assetId !== `${network}:${mintAddress}`) throw new IdentUnavailable('ident_contract_violation', 'identity service answered outside the registry contract', r.status);
    return r.json;
  }

  /**
   * Uma página da listagem do registro. Os itens voltam CRUS (`unknown`): quem sincroniza valida um por um e descarta o
   * que estiver fora do contrato, sem perder a página inteira por causa de um item ruim.
   */
  async listAssets(cursor: string | null, limit = 100): Promise<{ items: unknown[]; nextCursor: string | null; total: number }> {
    const r = await this.get(`/registry/assets?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    if (r.status !== 200) throw IdentReadClient.refused(r);
    const j = r.json as { schema?: unknown; items?: unknown; nextCursor?: unknown; total?: unknown } | null;
    if (!j || j.schema !== FEED_SCHEMA || !Array.isArray(j.items) || !(j.nextCursor === null || typeof j.nextCursor === 'string')) throw new IdentUnavailable('ident_contract_violation', 'identity service answered outside the registry contract', r.status);
    return { items: j.items, nextCursor: j.nextCursor as string | null, total: typeof j.total === 'number' ? j.total : j.items.length };
  }
}
