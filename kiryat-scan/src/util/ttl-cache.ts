/** Cache TTL com coalescência de chamadas simultâneas; só guarda sucesso. */
export class TtlCache {
  private readonly m = new Map<string, { at: number; v: unknown }>();
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly now: () => number;
  private readonly max: number;
  constructor(now: () => number, max: number) { this.now = now; this.max = max; }
  /** Devolve o valor em cache, junta chamadas simultâneas iguais e só guarda sucesso. */
  async get<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
    const hit = this.m.get(key);
    if (hit && this.now() - hit.at < ttl) return hit.v as T;
    const run = this.inflight.get(key) as Promise<T> | undefined;
    if (run) return run;
    const p = fn().then((v) => {
      if (this.m.size >= this.max) this.m.delete(this.m.keys().next().value as string);
      this.m.set(key, { at: this.now(), v });
      return v;
    }).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }
  size(): number { return this.m.size; }
}
