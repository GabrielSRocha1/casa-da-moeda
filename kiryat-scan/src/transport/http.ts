import { ChainIntelError } from '../model/errors.ts';
import { parseJsonLossless } from '../util/json.ts';

export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers: Record<string, string>;
  body?: string;
  timeoutMs: number;
  maxBytes: number;
}
export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}
/** Porta de transporte: substituível em testes e por clientes com proxy/mTLS. */
export interface Transport {
  send(req: HttpRequest): Promise<HttpResponse>;
}

export class FetchTransport implements Transport {
  async send(req: HttpRequest): Promise<HttpResponse> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), req.timeoutMs);
    try {
      const init: RequestInit = { method: req.method, headers: req.headers, signal: ctl.signal, redirect: 'error' };
      if (req.body !== undefined) init.body = req.body;
      const res = await fetch(req.url, init);
      const reader = res.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (reader) {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > req.maxBytes) {
            ctl.abort();
            throw new ChainIntelError('upstream_error', 'response too large', { retriable: false });
          }
          chunks.push(value);
        }
      }
      const headers: Record<string, string> = {};
      res.headers.forEach((v, k) => (headers[k] = v));
      return { status: res.status, headers, body: Buffer.concat(chunks).toString('utf8') };
    } catch (e) {
      if (e instanceof ChainIntelError) throw e;
      if (ctl.signal.aborted) throw new ChainIntelError('timeout', 'upstream timeout', { retriable: true });
      throw new ChainIntelError('upstream_unavailable', 'upstream connection failed', { retriable: true });
    } finally {
      clearTimeout(timer);
    }
  }
}

export interface EndpointConfig {
  /** URL base (sem credenciais embutidas). */
  url: string;
  /** Cabeçalhos de autenticação (ex.: x-api-key, project_id). Nunca aparecem em erros ou logs. */
  headers?: Record<string, string>;
  /** Limite de requisições/s para este endpoint (espaçamento mínimo entre chamadas). */
  maxRequestsPerSecond?: number;
}

export interface PoolOptions {
  timeoutMs?: number;
  maxBytes?: number;
  /** Tempo em que um endpoint com falha é evitado. */
  cooldownMs?: number;
  /** Esperas por Retry-After acima disso viram falha imediata. */
  maxRetryAfterMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface JsonResult {
  status: number;
  json: unknown;
}

export const redactUrl = (u: string): string => {
  try {
    const x = new URL(u);
    return `${x.origin}/…`; // o caminho pode carregar a chave do provedor (ex.: /v2/<key>): só a origem é seguro mostrar
  } catch {
    return '<invalid-url>';
  }
};

/** Pool de endpoints com failover, cooldown, limite de taxa e respeito a Retry-After. Lê JSON sem perda numérica. */
export class EndpointPool {
  private readonly endpoints: EndpointConfig[];
  private readonly transport: Transport;
  private readonly o: Required<PoolOptions>;
  private readonly downUntil = new Map<number, number>();
  private readonly nextAllowed = new Map<number, number>();

  constructor(endpoints: EndpointConfig[], transport: Transport, opts: PoolOptions = {}) {
    if (endpoints.length === 0) throw new ChainIntelError('not_configured', 'at least one endpoint is required');
    for (const e of endpoints) {
      let u: URL;
      try {
        u = new URL(e.url);
      } catch {
        throw new ChainIntelError('invalid_input', 'invalid endpoint URL');
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new ChainIntelError('invalid_input', 'endpoint must be http(s)');
      if (u.username || u.password) throw new ChainIntelError('invalid_input', 'credentials in endpoint URL are not allowed; use headers');
    }
    this.endpoints = endpoints;
    this.transport = transport;
    this.o = {
      timeoutMs: opts.timeoutMs ?? 10_000,
      maxBytes: opts.maxBytes ?? 8 * 1024 * 1024,
      cooldownMs: opts.cooldownMs ?? 15_000,
      maxRetryAfterMs: opts.maxRetryAfterMs ?? 5_000,
      now: opts.now ?? Date.now,
      sleep: opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    };
  }

  private order(): number[] {
    const now = this.o.now();
    const idx = this.endpoints.map((_, i) => i);
    const up = idx.filter((i) => (this.downUntil.get(i) ?? 0) <= now);
    const down = idx.filter((i) => !up.includes(i)).sort((a, b) => (this.downUntil.get(a) ?? 0) - (this.downUntil.get(b) ?? 0));
    return [...up, ...down];
  }

  /** Requisição JSON. 4xx (exceto 429) volta ao chamador; 5xx/429/rede fazem failover. */
  async json(method: 'GET' | 'POST', path: string, opts: { query?: Record<string, string | number | undefined>; body?: unknown } = {}): Promise<JsonResult> {
    let last: ChainIntelError | null = null;
    for (const i of this.order()) {
      const ep = this.endpoints[i]!;
      const url = new URL(ep.url.replace(/\/+$/, '') + path);
      for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
      const rps = ep.maxRequestsPerSecond;
      if (rps && rps > 0) {
        const wait = (this.nextAllowed.get(i) ?? 0) - this.o.now();
        this.nextAllowed.set(i, Math.max(this.o.now(), this.nextAllowed.get(i) ?? 0) + Math.ceil(1000 / rps));
        if (wait > 0) await this.o.sleep(wait);
      }
      const headers: Record<string, string> = { accept: 'application/json', ...(ep.headers ?? {}) };
      const req: HttpRequest = { method, url: url.toString(), headers, timeoutMs: this.o.timeoutMs, maxBytes: this.o.maxBytes };
      if (opts.body !== undefined) {
        req.body = JSON.stringify(opts.body);
        headers['content-type'] = 'application/json';
      }
      try {
        let res = await this.transport.send(req);
        // 429: respeita Retry-After quando cabe no limite; nós públicos costumam NÃO enviar o cabeçalho — nesse caso
        // recua 1,2 s e depois 2,4 s (no máximo 2 novas tentativas) antes de desistir do endpoint. Verificado ao vivo (TON/TRON).
        for (let attempt = 1; res.status === 429 && attempt <= 2; attempt++) {
          const raHeader = res.headers['retry-after'];
          const ra = raHeader === undefined || raHeader === '' ? NaN : Number(raHeader);
          const waitMs = Number.isFinite(ra) ? ra * 1000 : 1200 * attempt;
          if (waitMs > this.o.maxRetryAfterMs) break;
          await this.o.sleep(waitMs);
          res = await this.transport.send(req);
        }
        if (res.status === 429) throw new ChainIntelError('rate_limited', `upstream rate limited (${redactUrl(req.url)})`, { retriable: true });
        if (res.status >= 500) throw new ChainIntelError('upstream_unavailable', `upstream ${res.status} (${redactUrl(req.url)})`, { retriable: true });
        let json: unknown = null;
        if (res.body.length > 0) {
          try {
            json = parseJsonLossless(res.body);
          } catch {
            if (res.status >= 400) json = null;
            else throw new ChainIntelError('upstream_error', `upstream returned invalid JSON (${redactUrl(req.url)})`, { retriable: false });
          }
        }
        return { status: res.status, json };
      } catch (e) {
        if (!(e instanceof ChainIntelError)) throw e;
        if (!e.retriable) throw e;
        last = e;
        this.downUntil.set(i, this.o.now() + this.o.cooldownMs);
      }
    }
    throw last ?? new ChainIntelError('upstream_unavailable', 'no endpoint available');
  }
}

/** Cliente JSON-RPC 2.0 sobre o pool. Erros de aplicação NÃO provocam failover. */
export class JsonRpcClient {
  private readonly pool: EndpointPool;
  private id = 0;
  constructor(pool: EndpointPool) {
    this.pool = pool;
  }
  async call<T = unknown>(method: string, params: unknown[] | Record<string, unknown> = []): Promise<T> {
    const { status, json } = await this.pool.json('POST', '', { body: { jsonrpc: '2.0', id: ++this.id, method, params } });
    const o = json as { result?: unknown; error?: { code?: unknown; message?: unknown } } | null;
    if (o && o.error) {
      const code = typeof o.error.code === 'number' ? o.error.code : Number(String(o.error.code ?? ''));
      throw new RpcError(String(o.error.message ?? 'rpc error').slice(0, 300), Number.isFinite(code) ? code : null);
    }
    if (status >= 400 || !o || !('result' in o)) throw new ChainIntelError('upstream_error', `unexpected RPC response (${status})`, { retriable: false });
    return o.result as T;
  }
}

/** Erro de aplicação devolvido pelo nó (ex.: execution reverted, método inexistente). */
export class RpcError extends Error {
  readonly rpcCode: number | null;
  constructor(message: string, rpcCode: number | null) {
    super(message);
    this.name = 'RpcError';
    this.rpcCode = rpcCode;
  }
}
