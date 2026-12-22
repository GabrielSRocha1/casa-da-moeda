import type { HttpRequest, HttpResponse, Transport } from '../src/transport/http.ts';
import { createChainIntelligence, type ChainIntelligence, type NetworkConfig } from '../src/index.ts';

export interface Req {
  method: 'GET' | 'POST';
  url: URL;
  path: string;
  body: any;
  headers: Record<string, string>;
}
export type Reply = { status?: number; json?: unknown; text?: string; headers?: Record<string, string> } | undefined;

/** Transporte simulado: nenhuma rede real. Rota não prevista = 404 ruidoso e registrado em `misses`. */
export class FakeTransport implements Transport {
  readonly calls: Req[] = [];
  readonly misses: string[] = [];
  readonly handler: (r: Req) => Reply;
  constructor(handler: (r: Req) => Reply) {
    this.handler = handler;
  }
  async send(req: HttpRequest): Promise<HttpResponse> {
    const url = new URL(req.url);
    const r: Req = { method: req.method, url, path: url.pathname, body: req.body ? JSON.parse(req.body) : undefined, headers: req.headers };
    this.calls.push(r);
    const out = this.handler(r);
    if (!out) {
      this.misses.push(`${r.method} ${r.path}${url.search} ${req.body ?? ''}`);
      return { status: 404, headers: {}, body: '{"error":"no fixture"}' };
    }
    return { status: out.status ?? 200, headers: out.headers ?? {}, body: out.text ?? JSON.stringify(out.json) };
  }
}

export class RpcFail {
  code: number;
  message: string;
  constructor(code: number, message: string) {
    this.code = code;
    this.message = message;
  }
}
/** Servidor JSON-RPC 2.0: tabela método → resultado (ou função) ou RpcFail. */
type Plain = Record<string, unknown> | unknown[] | string | number | boolean | null | RpcFail;
export function jsonRpc(table: Record<string, Plain | ((params: any[]) => unknown)>): (r: Req) => Reply {
  return (r) => {
    if (r.method !== 'POST' || !r.body || typeof r.body.method !== 'string') return undefined;
    const h = table[r.body.method];
    if (h === undefined) return undefined;
    const v = typeof h === 'function' ? (h as (p: any[]) => unknown)(r.body.params) : h;
    if (v instanceof RpcFail) return { json: { jsonrpc: '2.0', id: r.body.id, error: { code: v.code, message: v.message } } };
    return { json: { jsonrpc: '2.0', id: r.body.id, result: v } };
  };
}
/** Tabela REST: "GET /caminho" (sem query) → resposta. Função recebe a Req. */
export function rest(table: Record<string, Plain | ((r: Req) => unknown)>): (r: Req) => Reply {
  return (r) => {
    const key = `${r.method} ${decodeURIComponent(r.path)}`;
    const h = table[key];
    if (h === undefined) return undefined;
    const v = typeof h === 'function' ? (h as (r: Req) => unknown)(r) : h;
    if (v && typeof v === 'object' && '__status' in (v as object)) return { status: (v as { __status: number }).__status, json: (v as { body?: unknown }).body ?? {} };
    return { json: v };
  };
}
export const status = (code: number, body: unknown = {}) => ({ __status: code, body });

export function makeService(networkId: string, handler: (r: Req) => Reply, extra: Partial<NetworkConfig> = {}, o: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): { svc: ChainIntelligence; tx: FakeTransport } {
  const tx = new FakeTransport(handler);
  const svc = createChainIntelligence({
    networks: [{ networkId, endpoints: [{ url: 'https://node.test' }], skipIdentityCheck: true, ...extra }],
    transport: tx,
    now: o.now ?? (() => 1_700_000_000_000),
    sleep: o.sleep ?? (async () => {}),
  });
  return { svc, tx };
}
export async function rejects(p: Promise<unknown>, code: string, msg?: RegExp): Promise<any> {
  try {
    await p;
  } catch (e: any) {
    if (e.code !== code) throw new Error(`expected error code ${code}, got ${e.code}: ${e.message}`);
    if (msg && !msg.test(e.message)) throw new Error(`message ${JSON.stringify(e.message)} does not match ${msg}`);
    return e;
  }
  throw new Error(`expected rejection with ${code}`);
}
