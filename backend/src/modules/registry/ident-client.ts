import { createHash, createPrivateKey, createPublicKey, randomBytes, sign, type KeyObject } from 'node:crypto';
import { AssetRecordSchema, type AssetRecord, type IssuerCandidate, type KutrNetwork, type TokenIssuedV2 } from './kutr.js';

/**
 * Cliente servidor-servidor do Kiryat Ident (OAuth 2.0 client credentials com `private_key_jwt`, EdDSA).
 * A chave privada nunca sai deste processo: a cada pedido de token assina-se uma assertiva de vida curta.
 */
export class IdentError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    /** Status HTTP devolvido pelo Ident; null quando nem houve resposta (rede, DNS, tempo esgotado). */
    public readonly status: number | null,
    /** true = vale tentar de novo depois; false = o Ident recusou e repetir não muda o resultado. */
    public readonly retryable: boolean,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'IdentError';
  }
}

export interface IdentClientConfig {
  baseUrl: string;
  clientId: string;
  privateKeyPem: string;
  fetchFn?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const RETRYABLE_STATUS = new Set([401, 408, 425, 429]);

export class IdentClient {
  private readonly base: string;
  private readonly key: KeyObject;
  private readonly kid: string;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private token: { value: string; expiresAt: number } | null = null;

  constructor(private readonly cfg: IdentClientConfig) {
    this.base = cfg.baseUrl.replace(/\/+$/, '');
    this.key = createPrivateKey(normalizePrivateKeyPem(cfg.privateKeyPem));
    if (this.key.asymmetricKeyType !== 'ed25519') throw new Error('IDENT_CLIENT_PRIVATE_KEY deve ser uma chave Ed25519.');
    const der = createPublicKey(this.key).export({ type: 'spki', format: 'der' });
    this.kid = 'kkey_' + createHash('sha256').update(der).digest('hex').slice(0, 24);
    this.fetchFn = cfg.fetchFn ?? fetch;
    this.now = cfg.now ?? Date.now;
    // O Ident confere o ativo na rede antes de responder; RPC lento não deve virar tempo esgotado à toa.
    this.timeoutMs = cfg.timeoutMs ?? 20_000;
  }

  /** Identificador da chave pública — é o que o operador do Ident vê ao cadastrar este cliente. */
  get keyId(): string {
    return this.kid;
  }

  private assertion(): string {
    const iat = Math.floor(this.now() / 1000);
    const head = b64u(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: this.kid }));
    const body = b64u(
      JSON.stringify({ iss: this.cfg.clientId, sub: this.cfg.clientId, aud: `${this.base}/oauth/token`, iat, exp: iat + 60, jti: randomBytes(16).toString('hex') }),
    );
    return `${head}.${body}.${b64u(sign(null, Buffer.from(`${head}.${body}`), this.key))}`;
  }

  private async http(url: string, init: RequestInit): Promise<{ status: number; json: any }> {
    let res: Response;
    try {
      res = await this.fetchFn(url, { ...init, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (e) {
      const cause = (e as { cause?: { code?: string } })?.cause?.code ?? (e as Error)?.name ?? 'ERROR';
      throw new IdentError('IDENT_UNREACHABLE', `Kiryat Ident inacessível (${cause}).`, null, true);
    }
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      json = null;
    }
    return { status: res.status, json };
  }

  private async accessToken(force = false): Promise<string> {
    if (!force && this.token && this.token.expiresAt - 30_000 > this.now()) return this.token.value;
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: this.assertion(),
    });
    const { status, json } = await this.http(`${this.base}/oauth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
    });
    if (status !== 200 || typeof json?.access_token !== 'string') {
      // Credencial recusada (chave revogada, cliente desligado) só se resolve com ação de operador; depois disso o reenvio funciona.
      throw new IdentError(`IDENT_AUTH_${String(json?.error ?? 'failed').toUpperCase()}`, 'Kiryat Ident recusou a credencial de serviço.', status, true);
    }
    this.token = { value: json.access_token, expiresAt: this.now() + Number(json.expires_in ?? 0) * 1000 };
    return this.token.value;
  }

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; json: any }> {
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(attempt > 0);
      const r = await this.http(`${this.base}${path}`, {
        method,
        headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      // Token vencido/revogado entre a emissão e o uso: pede outro UMA vez.
      if (r.status === 401 && attempt === 0) continue;
      return r;
    }
  }

  private fail(r: { status: number; json: any }): never {
    const e = r.json?.error ?? {};
    const retryable = r.status >= 500 || RETRYABLE_STATUS.has(r.status);
    throw new IdentError(typeof e.code === 'string' ? e.code : `IDENT_HTTP_${r.status}`, typeof e.message === 'string' ? e.message : 'Kiryat Ident recusou a requisição.', r.status, retryable, e.details ?? r.json);
  }

  /** Cadastra (ou reencontra) o candidato a emissor. Idempotente por `externalRef`. */
  async ensureIssuer(c: IssuerCandidate, network: KutrNetwork): Promise<{ issuerId: string; created: boolean }> {
    const r = await this.call('POST', '/api/v1/service/issuers', { ...c, authorizedNetworks: [network] });
    if ((r.status !== 200 && r.status !== 201) || typeof r.json?.issuerId !== 'string') this.fail(r);
    return { issuerId: r.json.issuerId, created: r.json.created === true };
  }

  /** Envia o evento de criação. Reenviar o mesmo evento devolve o mesmo registro (`idempotent: true`). */
  async sendTokenIssued(event: TokenIssuedV2): Promise<{ idempotent: boolean; asset: AssetRecord }> {
    const r = await this.call('POST', '/api/v1/service/tokens/issued', event);
    // 422 com `steps` = o cadastro foi tentado e recusado; 422 com `error` (ex.: mint inexistente na rede) segue o caminho comum.
    if (r.status === 422 && Array.isArray(r.json?.steps)) {
      const step = (r.json?.steps ?? []).find((s: any) => s.status === 'failed');
      throw new IdentError(step?.code ?? 'REGISTRATION_REFUSED', step?.message ?? 'O Kiryat Ident recusou o cadastro do token.', 422, false, r.json);
    }
    if (r.status !== 200 && r.status !== 201) this.fail(r);
    const asset = AssetRecordSchema.safeParse(r.json?.asset);
    if (!asset.success) throw new IdentError('IDENT_CONTRACT_VIOLATION', 'Resposta do Kiryat Ident fora do contrato do registro.', r.status, true);
    return { idempotent: r.json.idempotent === true, asset: asset.data };
  }

  /** Registro canônico do ativo; `null` quando o ativo não tem identidade registrada. */
  async getAsset(network: KutrNetwork, mintAddress: string): Promise<AssetRecord | null> {
    const r = await this.call('GET', `/api/v1/service/registry/assets/${network}/${encodeURIComponent(mintAddress)}`);
    if (r.status === 404 && r.json?.error?.code === 'ASSET_NOT_REGISTERED') return null;
    if (r.status !== 200) this.fail(r);
    const asset = AssetRecordSchema.safeParse(r.json);
    if (!asset.success) throw new IdentError('IDENT_CONTRACT_VIOLATION', 'Resposta do Kiryat Ident fora do contrato do registro.', r.status, true);
    return asset.data;
  }
}

/**
 * Aceita a chave como costuma chegar de um painel de variáveis: com "\n" literais, com as quebras de linha trocadas por
 * espaços (campo de uma linha só), entre aspas, ou só o miolo em base64. Devolve um PEM PKCS#8 bem formado.
 * Não valida a chave: isso continua com createPrivateKey.
 */
export function normalizePrivateKeyPem(raw: string): string {
  const text = raw.replace(/\\r/g, '').replace(/\\n/g, '\n').trim().replace(/^["']|["']$/g, '');
  const m = /-----BEGIN ([A-Z0-9 ]*PRIVATE KEY)-----([\s\S]*?)-----END \1-----/.exec(text);
  const label = m ? m[1]! : 'PRIVATE KEY';
  const body = (m ? m[2]! : text).replace(/\s+/g, '');
  if (!body || !/^[A-Za-z0-9+/=]+$/.test(body)) return text; // não parece PEM: deixa o erro original aparecer
  return `-----BEGIN ${label}-----\n${body.match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`;
}

/** Cria o cliente a partir do ambiente; `null` quando a integração está desligada (padrão). */
export function createIdentClientFromEnv(env: { IDENT_ENABLED: boolean; IDENT_API_URL?: string; IDENT_CLIENT_ID?: string; IDENT_CLIENT_PRIVATE_KEY?: string }): IdentClient | null {
  if (!env.IDENT_ENABLED) return null;
  return new IdentClient({ baseUrl: env.IDENT_API_URL!, clientId: env.IDENT_CLIENT_ID!, privateKeyPem: env.IDENT_CLIENT_PRIVATE_KEY! });
}
