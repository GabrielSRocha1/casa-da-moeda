import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { evaluate, validateRule } from './alerts.ts';
import { toLite } from './diff.ts';
import type { PortfolioService } from './service.ts';
import type { AlertEvent, AlertRule, PortfolioEntry, SnapshotLite } from './types.ts';

export interface WatchState {
  last: SnapshotLite | null;
  events: AlertEvent[];
  seen: string[];
  run: { runs: number; lastRunAt: string | null; lastOkAt: string | null; lastError: string | null };
}
export interface WatchStore { load(): WatchState | null; save(s: WatchState): void }
export class MemoryWatchStore implements WatchStore {
  private s: WatchState | null = null;
  load(): WatchState | null { return this.s ? structuredClone(this.s) : null; }
  save(s: WatchState): void { this.s = structuredClone(s); }
}
/** JSON em disco com escrita atômica (arquivo temporário + rename). Contém apenas endereços públicos já monitorados e eventos. */
export class FileWatchStore implements WatchStore {
  private readonly path: string;
  constructor(path: string) { this.path = path; }
  load(): WatchState | null {
    try { const v = JSON.parse(readFileSync(this.path, 'utf8')) as WatchState; return v && typeof v === 'object' && Array.isArray(v.events) ? v : null; } catch { return null; }
  }
  save(s: WatchState): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(s), { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
/** Destino opcional de alertas do operador (e-mail, webhook…). Falhas do destino não interrompem o monitor. */
export interface AlertSink { notify(e: AlertEvent): void | Promise<void> }

export interface MonitorOptions {
  service: PortfolioService;
  entries: PortfolioEntry[];
  rules?: AlertRule[];
  store?: WatchStore;
  sink?: AlertSink;
  intervalMs?: number;
  now?: () => number;
  maxEvents?: number;
}
const DEFAULT_RULES = (): AlertRule[] => [{ id: 'any-movement', name: 'Qualquer movimentação', kind: 'movement', direction: 'any' }, { id: 'new-asset', name: 'Novo ativo', kind: 'new-asset' }];

/**
 * Monitora a lista de favoritos configurada pelo operador, em intervalo fixo. Somente leitura: consulta saldos e movimentações
 * públicos. A primeira execução só registra a linha de base (não gera alertas do passado).
 */
export class PortfolioMonitor {
  private readonly o: MonitorOptions;
  private readonly now: () => number;
  private state: WatchState;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  readonly entries: PortfolioEntry[];
  readonly rules: AlertRule[];

  constructor(o: MonitorOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.entries = o.entries;
    this.rules = (o.rules ?? DEFAULT_RULES()).map(validateRule);
    this.state = o.store?.load() ?? { last: null, events: [], seen: [], run: { runs: 0, lastRunAt: null, lastOkAt: null, lastError: null } };
  }

  async tick(): Promise<{ ok: boolean; newEvents: AlertEvent[] }> {
    if (this.running) return { ok: false, newEvents: [] };
    this.running = true;
    const run = this.state.run;
    run.runs++; run.lastRunAt = new Date(this.now()).toISOString();
    try {
      const snap = await this.o.service.snapshot(this.entries, { refresh: true });
      const mv = await this.o.service.movements(this.entries, { limit: 25, refresh: true });
      const cur = toLite(snap);
      const labels: Record<string, string | null> = {};
      for (const e of this.entries) if (e.label) labels[`${e.network}|${e.address}`] = e.label;
      const all = evaluate({ rules: this.rules, prev: this.state.last, curr: cur, movements: mv.items, labels });
      const seen = new Set(this.state.seen);
      const baseline = this.state.last === null && run.lastOkAt === null;
      const fresh = all.filter((e) => !seen.has(e.id));
      for (const e of all) seen.add(e.id);
      const emitted = baseline ? [] : fresh;
      this.state.last = cur;
      this.state.seen = [...seen].slice(-2000);
      this.state.events = [...emitted, ...this.state.events].slice(0, this.o.maxEvents ?? 200);
      run.lastOkAt = new Date(this.now()).toISOString(); run.lastError = null;
      this.persist();
      for (const e of emitted) { try { await this.o.sink?.notify(e); } catch { /* destino do operador não derruba o monitor */ } }
      return { ok: true, newEvents: emitted };
    } catch (x) {
      run.lastError = x instanceof Error ? x.message.slice(0, 200) : 'erro desconhecido';
      this.persist();
      return { ok: false, newEvents: [] };
    } finally { this.running = false; }
  }
  private persist(): void { try { this.o.store?.save(this.state); } catch (x) { this.state.run.lastError = `falha ao gravar estado: ${x instanceof Error ? x.message.slice(0, 120) : ''}`; } }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => { void this.tick(); }, this.o.intervalMs ?? 60_000);
    this.timer.unref?.();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Estado público do monitor (somente endereços públicos, regras e eventos). */
  status(): { configured: true; intervalMs: number; entries: PortfolioEntry[]; rules: AlertRule[]; run: WatchState['run']; lastReadAt: string | null; lastTotalUsd: string | null; lastComplete: boolean | null; events: AlertEvent[]; notice: string } {
    return { configured: true, intervalMs: this.o.intervalMs ?? 60_000, entries: this.entries, rules: this.rules, run: this.state.run, lastReadAt: this.state.last ? new Date(this.state.last.t).toISOString() : null, lastTotalUsd: this.state.last?.totalUsd ?? null, lastComplete: this.state.last?.complete ?? null, events: this.state.events, notice: 'Monitoramento por leituras periódicas (intervalo acima); eventos podem chegar com atraso e a lista pode estar incompleta se a rede/indexador não expõe todo o histórico.' };
  }
}
