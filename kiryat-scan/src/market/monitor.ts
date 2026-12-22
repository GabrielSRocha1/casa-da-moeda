import type { MarketService } from './service.ts';
import { evaluateMarketAlerts, validateMarketRule, type MarketAlertEvent, type MarketAlertRule, type PriceSample } from './alerts.ts';
import type { Pair } from './types.ts';

export interface MarketAlertSink { notify(e: MarketAlertEvent): void | Promise<void> }
export interface MarketMonitorOptions { service: MarketService; pairs: Pair[]; rules: MarketAlertRule[]; intervalMs?: number; now?: () => number; sink?: MarketAlertSink; maxSamples?: number; maxEvents?: number }
/** Monitor em memória de pares configurados pelo operador. Somente leitura de mercado público. */
export class MarketMonitor {
  private readonly o: MarketMonitorOptions;
  private readonly now: () => number;
  private readonly rules: MarketAlertRule[];
  private samples: PriceSample[] = [];
  private events: MarketAlertEvent[] = [];
  private readonly seen = new Set<string>();
  private run = { runs: 0, lastRunAt: null as string | null, lastError: null as string | null };
  private timer: ReturnType<typeof setInterval> | null = null;
  private busy = false;
  constructor(o: MarketMonitorOptions) { this.o = o; this.now = o.now ?? Date.now; this.rules = o.rules.map(validateMarketRule); }
  async tick(): Promise<MarketAlertEvent[]> {
    if (this.busy) return [];
    this.busy = true; this.run.runs++; this.run.lastRunAt = new Date(this.now()).toISOString();
    const fresh: MarketAlertEvent[] = [];
    try {
      const validations = [];
      const t = this.now();
      for (const p of this.o.pairs) {
        const c = await this.o.service.compare(p);
        const key = `${p.base}/${p.quote}`;
        for (const [id, r] of Object.entries(c.exchanges)) if (r.data) this.samples.push({ t, pair: key, source: id, price: r.data.last });
        if (c.validation.reference && (c.validation.status === 'consistent' || c.validation.status === 'divergent')) this.samples.push({ t, pair: key, source: '*', price: c.validation.reference });
        validations.push({ pair: key, spreadAcrossPct: c.validation.spreadAcrossPct, status: c.validation.status, checks: c.validation.checks });
      }
      this.samples = this.samples.slice(-(this.o.maxSamples ?? 5000));
      for (const e of evaluateMarketAlerts({ rules: this.rules, samples: this.samples, validations, now: t })) if (!this.seen.has(e.id)) { this.seen.add(e.id); fresh.push(e); }
      this.events = [...fresh, ...this.events].slice(0, this.o.maxEvents ?? 200);
      this.run.lastError = null;
      for (const e of fresh) { try { await this.o.sink?.notify(e); } catch { /* destino do operador não derruba o monitor */ } }
    } catch (e) { this.run.lastError = e instanceof Error ? e.message.slice(0, 200) : 'erro desconhecido'; } finally { this.busy = false; }
    return fresh;
  }
  start(): void { if (this.timer) return; void this.tick(); this.timer = setInterval(() => { void this.tick(); }, this.o.intervalMs ?? 60_000); this.timer.unref?.(); }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }
  status() { return { configured: true as const, intervalMs: this.o.intervalMs ?? 60_000, pairs: this.o.pairs, rules: this.rules, run: this.run, samples: this.samples.length, events: this.events, notice: 'Monitoramento por leituras periódicas de fontes públicas; eventos podem atrasar.' }; }
}
