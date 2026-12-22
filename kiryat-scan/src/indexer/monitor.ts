import type { IndexerConfig } from './types.ts';
import type { IndexerStatus } from './engine.ts';

export interface Alert { severity: 'warning' | 'critical'; code: string; message: string }

/** Regras de alerta (puras). Cada alerta tem código estável para roteamento (e-mail, pager…). */
export function evaluateAlerts(s: IndexerStatus, cfg: IndexerConfig, x: { now: number; lastProgress: number | null; recentReorg: boolean }): Alert[] {
  const a: Alert[] = [];
  if (s.state === 'blocked') a.push({ severity: 'critical', code: 'BLOCKED', message: `indexing is blocked and needs an operator: ${s.blockedReason ?? 'unknown reason'}` });
  if (s.lagHeights !== null) {
    if (s.lagHeights >= cfg.lagCritical) a.push({ severity: 'critical', code: 'LAG_CRITICAL', message: `indexer is ${s.lagHeights} heights behind the chain head` });
    else if (s.lagHeights >= cfg.lagWarn) a.push({ severity: 'warning', code: 'LAG_WARN', message: `indexer is ${s.lagHeights} heights behind the chain head` });
  }
  const behind = (s.lagHeights ?? 0) >= cfg.lagWarn;
  if (behind && s.state !== 'blocked') {
    const since = x.lastProgress ?? 0;
    if (x.now - since > cfg.stallMs) a.push({ severity: 'critical', code: 'STALLED', message: `no progress for ${Math.round((x.now - since) / 1000)}s while behind` });
  }
  if (s.consecutiveFailures >= 3) a.push({ severity: s.consecutiveFailures >= 10 ? 'critical' : 'warning', code: 'CYCLE_FAILURES', message: `${s.consecutiveFailures} consecutive failed cycles: ${s.lastError ?? ''}` });
  const usable = s.endpoints.filter((e) => e.enabled);
  if (usable.length > 0 && s.healthyEndpoints === 0) a.push({ severity: 'critical', code: 'NODES_DOWN', message: 'no healthy RPC endpoint' });
  else if (s.healthyEndpoints < cfg.minHealthyEndpoints) a.push({ severity: 'warning', code: 'NO_REDUNDANCY', message: `${s.healthyEndpoints} healthy endpoint(s); at least ${cfg.minHealthyEndpoints} required for redundancy` });
  for (const e of s.endpoints) if (e.enabled && (e.state === 'lagging' || e.state === 'down')) a.push({ severity: 'warning', code: `NODE_${e.state.toUpperCase()}`, message: `endpoint ${e.id} is ${e.state}${e.lagSlots ? ` (${e.lagSlots} behind)` : ''}` });
  if (s.finalizedLagHeights !== null && s.finalizedLagHeights > cfg.lagCritical) a.push({ severity: 'warning', code: 'FINALIZATION_LAG', message: `finalization is ${s.finalizedLagHeights} heights behind` });
  if (x.recentReorg) a.push({ severity: 'warning', code: 'RECENT_REORG', message: 'a chain reorganization was handled in the last hour' });
  return a;
}
