// Monitor do Kiryat Global Connect (Fase 7): avalia o estado a cada ciclo e mantém a lista de alertas.
// Só observa. Não corrige nada, não envia nada para fora, não toca em contrato: registra no log e no arquivo de eventos.
//
// Um alerta é uma CONDIÇÃO: abre quando aparece, fica aberto enquanto durar e é resolvido quando some.
// A exceção é a alteração inesperada de saldo, que é um FATO pontual: fica aberta por um período fixo (holdMs).
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { units } from '../solana/layouts.js';
import { percent } from '../engines/economics.js';

export const ALERTS = {
  RESERVE_DIVERGENCE: { severity: 'critical', title: 'Divergência de reservas' },
  CONTRACT_READ_FAILED: { severity: 'warning', title: 'Falha de leitura do contrato' },
  UNEXPECTED_BALANCE_CHANGE: { severity: 'critical', title: 'Alteração inesperada de saldo' },
  SUPPLY_INCONSISTENT: { severity: 'critical', title: 'Inconsistência de supply' },
  INDEXING_FAILED: { severity: 'warning', title: 'Falha de indexação' },
  API_UNAVAILABLE: { severity: 'warning', title: 'API indisponível' },
  PRICE_STALE: { severity: 'warning', title: 'Dados de preço desatualizados' },
};
const MAX_EVENTS = 5000;

/**
 * @param {{ store: object, onchain: object, registry: object, upstreams?: object[], file?: string|null, clock?: () => Date,
 *           logger?: { info: Function, warn: Function }, maxAgeMs?: number, holdMs?: number, healthPath?: string }} o
 *   `maxAgeMs`: idade a partir da qual o registro e a leitura de um token contam como vencidos.
 *   `holdMs`: por quanto tempo uma alteração inesperada de saldo fica aberta (padrão 24 h).
 */
export function createMonitor(o) {
  const now = () => (o.clock ? o.clock() : new Date());
  const maxAgeMs = o.maxAgeMs ?? 15 * 60_000, holdMs = o.holdMs ?? 24 * 3_600_000;
  const startedAt = now().getTime();
  const open = new Map();      // chave → alerta aberto
  let resolved = [];           // últimos resolvidos, do mais novo para o mais velho
  const sticky = new Map();    // chave → { until, alert } (fatos pontuais)
  const previous = new Map();  // mint → última leitura boa
  const lastOk = new Map();    // mint → ms da última leitura boa
  let tokens = [], lastEvaluation = null, events = 0;

  const key = (code, subject) => `${code}|${subject}`;
  function persist(event) {
    if (!o.file) return;
    try {
      appendFileSync(o.file, JSON.stringify(event) + '\n');
      if (++events > MAX_EVENTS * 2) { // compacta: fica com a metade mais nova
        const lines = readFileSync(o.file, 'utf8').split('\n').filter(Boolean).slice(-MAX_EVENTS);
        writeFileSync(o.file + '.tmp', lines.join('\n') + '\n'); renameSync(o.file + '.tmp', o.file); events = lines.length;
      }
    } catch { o.logger?.warn({ event: 'alert_log_write_failed' }); }
  }
  // ao subir: reconstrói os alertas abertos a partir do arquivo, para "aberto desde" sobreviver a um reinício
  if (o.file && existsSync(o.file)) {
    for (const line of readFileSync(o.file, 'utf8').split('\n')) {
      if (!line) continue;
      let e; try { e = JSON.parse(line); } catch { continue; } // linha truncada por queda: ignora
      events++;
      if (!e || typeof e.key !== 'string' || !ALERTS[e.alert?.code]) continue;
      if (e.type === 'opened') open.set(e.key, e.alert);
      else if (e.type === 'resolved') { open.delete(e.key); resolved.unshift({ ...e.alert, resolvedAt: e.at }); }
    }
    resolved = resolved.slice(0, 200);
    for (const [k, a] of open) if (a.code === 'UNEXPECTED_BALANCE_CHANGE') sticky.set(k, { until: Date.parse(a.openedAt) + holdMs, alert: a });
  }

  /** Condições presentes agora: Map chave → { code, subject, mint?, details }. */
  async function conditions() {
    const found = new Map(), t = now().getTime();
    const add = (code, subject, details, mint) => found.set(key(code, subject), { code, subject, ...(mint ? { mint } : {}), details });

    // --- indexação (registro de tokens)
    const reg = o.registry.status(), scan = o.store.lastScan();
    if (reg.lastError) add('INDEXING_FAILED', 'registry', { reason: reg.lastError.code, lastOkAt: scan?.at ?? null });
    else if (scan && t - Date.parse(scan.at) > maxAgeMs) add('INDEXING_FAILED', 'registry', { reason: 'REGISTRY_STALE', lastOkAt: scan.at });
    else if (!scan && t - startedAt > maxAgeMs) add('INDEXING_FAILED', 'registry', { reason: 'NEVER_COMPLETED', lastOkAt: null });

    // --- fontes (Scan, Ident): consulta de saúde
    for (const u of o.upstreams ?? []) {
      const r = await u.get(o.healthPath ?? '/api/v1/health');
      if (r.state !== 'ok' || r.status !== 200) add('API_UNAVAILABLE', u.name, { reason: r.reason ?? `HTTP_${r.status}`, lastOkAt: u.health().lastOkAt });
    }

    // --- cada token presente no registro
    const list = o.store.list().filter((x) => x.presence === 'present');
    const reads = list.length ? await o.onchain.readMany(list) : [];
    tokens = list.map((tk, i) => {
      const r = reads[i], s = r.snapshot;
      if (r.state === 'ok') lastOk.set(tk.mint, t);
      else add('CONTRACT_READ_FAILED', tk.mint, { reason: r.reason ?? 'ONCHAIN_READ_FAILED', state: r.state }, tk.mint);

      const okAt = lastOk.get(tk.mint) ?? null;
      if ((okAt !== null && t - okAt > maxAgeMs) || (okAt === null && t - startedAt > maxAgeMs)) add('PRICE_STALE', tk.mint, { lastGoodReadAt: okAt ? new Date(okAt).toISOString() : null, maxAgeSeconds: maxAgeMs / 1000 }, tk.mint);

      if (r.state === 'ok') {
        const amount = (v) => units(v, s.reserveDecimals);
        // reserva abaixo do necessário para recomprar todo o circulante
        if (s.coverageBps !== null && s.coverageBps < 10_000n) add('RESERVE_DIVERGENCE', tk.mint, { reason: 'RESERVE_BELOW_BUYBACK', coveragePercent: percent(s.coverageBps), reserve: amount(s.reserve), required: amount(s.requiredReserve) }, tk.mint);
        // caminho emissor + pool: saldo real menor que o que o contrato contabiliza
        else if (s.accounted && s.reserve < s.accounted.reserve) add('RESERVE_DIVERGENCE', tk.mint, { reason: 'BALANCE_BELOW_CONTRACT_ACCOUNTING', reserve: amount(s.reserve), accounted: amount(s.accounted.reserve) }, tk.mint);

        const p = previous.get(tk.mint);
        if (s.supplyConsistent === false) add('SUPPLY_INCONSISTENT', tk.mint, { reason: 'SUPPLY_DIFFERS_FROM_STOCK_PLUS_CIRCULATING', supply: units(s.supply, s.decimals), locked: units(s.locked, s.decimals), circulating: units(s.circulating, s.decimals) }, tk.mint);
        // cofre com emissão encerrada: o supply não pode mais crescer
        else if (p && p.path === 'vault' && p.phase === 2 && s.supply > p.supply) add('SUPPLY_INCONSISTENT', tk.mint, { reason: 'SUPPLY_GREW_AFTER_ISSUANCE_CLOSED', before: units(p.supply, s.decimals), after: units(s.supply, s.decimals) }, tk.mint);

        // a reserva caiu sem que o circulante caísse: não foi uma recompra
        if (p && s.slot !== p.slot && s.reserve < p.reserve && s.circulating >= p.circulating) {
          const k = key('UNEXPECTED_BALANCE_CHANGE', tk.mint);
          sticky.set(k, { until: t + holdMs, alert: { code: 'UNEXPECTED_BALANCE_CHANGE', subject: tk.mint, mint: tk.mint, details: { reason: 'RESERVE_FELL_WITHOUT_BUYBACK', reserveBefore: amount(p.reserve), reserveAfter: amount(s.reserve), circulatingBefore: units(p.circulating, s.decimals), circulatingAfter: units(s.circulating, s.decimals), slotBefore: p.slot, slotAfter: s.slot } } });
        }
        previous.set(tk.mint, { slot: s.slot, path: s.path, phase: s.phase, supply: s.supply, reserve: s.reserve, circulating: s.circulating });
      }
      return {
        mint: tk.mint, emissionPath: tk.emissionPath, read: r.state, readAt: s?.readAt ?? null, slot: s?.slot ?? null,
        ...(s ? { coveragePercent: s.coverageBps !== null ? percent(s.coverageBps) : null, reserve: units(s.reserve, s.reserveDecimals), requiredReserve: units(s.requiredReserve, s.reserveDecimals), circulating: units(s.circulating, s.decimals), buyPaused: s.buyPaused } : {}),
      };
    });
    for (const [k, v] of sticky) { if (v.until <= t) sticky.delete(k); else found.set(k, v.alert); }
    return found;
  }

  let running = false;
  /** Um ciclo: abre o que apareceu, atualiza o que continua e resolve o que sumiu. Nunca lança. */
  async function evaluate() {
    if (running) return { skipped: true };
    running = true;
    try {
      const found = await conditions(), at = now().toISOString(), changes = { opened: [], resolved: [] };
      for (const [k, c] of found) {
        const cur = open.get(k);
        if (cur) { cur.lastSeenAt = at; cur.seen++; cur.details = c.details; continue; }
        const alert = { ...c, severity: ALERTS[c.code].severity, title: ALERTS[c.code].title, openedAt: at, lastSeenAt: at, seen: 1 };
        open.set(k, alert); changes.opened.push(alert);
        persist({ type: 'opened', at, key: k, alert });
        o.logger?.warn({ event: 'alert_opened', code: c.code, severity: alert.severity, subject: c.subject, ...c.details });
      }
      for (const [k, a] of [...open]) {
        if (found.has(k)) continue;
        open.delete(k); resolved.unshift({ ...a, resolvedAt: at }); resolved = resolved.slice(0, 200); changes.resolved.push(a);
        persist({ type: 'resolved', at, key: k, alert: a });
        o.logger?.info({ event: 'alert_resolved', code: a.code, subject: a.subject, openedAt: a.openedAt });
      }
      lastEvaluation = at;
      return { skipped: false, ...changes };
    } catch (err) {
      o.logger?.warn({ event: 'monitor_cycle_failed', code: err?.code ?? 'MONITOR_FAILED' });
      return { skipped: false, error: err?.code ?? 'MONITOR_FAILED' };
    } finally { running = false; }
  }

  const rank = { critical: 0, warning: 1 };
  return {
    evaluate,
    open: () => [...open.values()].sort((a, b) => rank[a.severity] - rank[b.severity] || a.openedAt.localeCompare(b.openedAt)),
    resolved: () => resolved.slice(),
    tokens: () => tokens.slice(),
    status: () => ({ lastEvaluation, open: open.size, critical: [...open.values()].filter((a) => a.severity === 'critical').length, persistent: !!o.file }),
  };
}
