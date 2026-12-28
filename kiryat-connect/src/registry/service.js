// Ciclo do registro: varre a rede, grava o que achou e pergunta ao Ident sobre cada token.
// Idempotente: rodar duas vezes seguidas não duplica nem altera nada além dos horários de leitura.
import { discover } from './discovery.js';
import { mergeIdentity } from './identity.js';

/**
 * @param {{ rpc: object, store: ReturnType<import('./store.js').createStore>, ident?: object|null, program: string, cluster: string,
 *           logger?: { info: Function, warn: Function }, clock?: () => Date }} o
 */
export function createRegistryService(o) {
  const log = o.logger ?? { info() {}, warn() {} };
  const now = () => (o.clock ? o.clock() : new Date()).toISOString();
  const status = { running: false, lastOkAt: null, lastError: null, cycles: 0 };

  async function cycle() {
    if (status.running) return { skipped: true };
    status.running = true;
    try {
      const scan = await discover({ rpc: o.rpc, program: o.program, cluster: o.cluster });
      const changes = o.store.apply(scan);
      if (o.ident) {
        for (const t of o.store.list()) {
          if (t.presence !== 'present') continue;
          o.store.setIdentity(t.mint, mergeIdentity(t.identity, await o.ident.lookup(t.mint)));
        }
      }
      status.lastOkAt = now(); status.lastError = null; status.cycles++;
      if (changes.added.length || changes.missing.length || changes.returned.length) log.info({ event: 'registry_changed', ...changes });
      return { skipped: false, slot: scan.slot, found: scan.tokens.length, rejected: scan.rejected.length, ...changes };
    } catch (err) {
      // o registro anterior continua valendo; só fica mais velho
      status.lastError = { at: now(), code: err?.code ?? 'DISCOVERY_FAILED' };
      log.warn({ event: 'registry_cycle_failed', code: status.lastError.code });
      return { skipped: false, error: status.lastError.code };
    } finally { status.running = false; }
  }

  let timer = null;
  return {
    cycle,
    start(intervalMs) { void cycle(); timer = setInterval(() => void cycle(), intervalMs); timer.unref?.(); },
    stop() { if (timer) clearInterval(timer); timer = null; },
    status: () => ({ ...status }),
  };
}
