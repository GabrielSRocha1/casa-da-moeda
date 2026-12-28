// Histórico de preço. Começa no dia em que o serviço entra no ar: não existe série anterior e nada é reconstruído.
// Cada ponto é uma leitura REAL da rede (nunca dado antigo repetido). Arquivo só de acréscimo, uma linha JSON por ponto;
// quando passa do limite por token, o arquivo é regravado sem os pontos mais velhos.
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { percent } from './economics.js';
import { units } from '../solana/layouts.js';

/**
 * @param {{ file?: string|null, maxPerToken?: number, minGapMs?: number, clock?: () => Date }} o
 *   Sem `file` o histórico vive só na memória (testes). `minGapMs`: intervalo mínimo entre dois pontos do mesmo token.
 */
export function createHistory(o = {}) {
  const maxPerToken = o.maxPerToken ?? 9000, minGapMs = o.minGapMs ?? 60_000; // 9000 pontos ≈ 31 dias a cada 5 min
  const now = () => (o.clock ? o.clock() : new Date());
  const series = new Map();
  let lines = 0;
  const push = (p) => { let s = series.get(p.mint); if (!s) series.set(p.mint, (s = [])); s.push(p); };
  const valid = (p) => p && typeof p.mint === 'string' && typeof p.at === 'string' && !Number.isNaN(Date.parse(p.at)) && typeof p.price === 'string';

  if (o.file) {
    try {
      for (const line of readFileSync(o.file, 'utf8').split('\n')) {
        if (!line) continue;
        try { const p = JSON.parse(line); if (valid(p)) { push(p); lines++; } } catch { /* linha cortada por queda de energia: ignora só ela */ }
      }
      for (const s of series.values()) { s.sort((a, b) => a.at.localeCompare(b.at)); if (s.length > maxPerToken) s.splice(0, s.length - maxPerToken); }
    } catch (err) { if (err.code !== 'ENOENT') throw new Error('histórico ilegível: ' + err.code); }
  }
  const compact = () => {
    const all = [...series.values()].flat();
    const tmp = o.file + '.tmp';
    writeFileSync(tmp, all.map((p) => JSON.stringify(p)).join('\n') + (all.length ? '\n' : ''));
    renameSync(tmp, o.file); lines = all.length;
  };

  return {
    /** Guarda um ponto a partir de uma leitura da rede. Devolve false se for cedo demais para um ponto novo. */
    record(t, s) {
      const at = now(), list = series.get(t.mint), last = list?.[list.length - 1];
      if (last && at.getTime() - Date.parse(last.at) < minGapMs) return false;
      const unit = t.reserveAsset ?? t.contracts.reserveMint;
      const p = {
        mint: t.mint, at: at.toISOString(), slot: s.slot, unit,
        price: units(s.priceScaled, 9 + s.reserveDecimals), netRedemption: units(s.netRedemptionScaled, 9 + s.reserveDecimals),
        coveragePercent: percent(s.coverageBps), circulating: units(s.circulating, s.decimals), reserve: units(s.reserve, s.reserveDecimals), phase: s.phase,
      };
      push(p);
      const mine = series.get(t.mint);
      if (mine.length > maxPerToken) mine.splice(0, mine.length - maxPerToken);
      if (o.file) {
        mkdirSync(path.dirname(o.file), { recursive: true });
        appendFileSync(o.file, JSON.stringify(p) + '\n'); lines++;
        if (lines > [...series.values()].reduce((n, x) => n + x.length, 0) * 2 + 1000) compact();
      }
      return true;
    },
    /** Pontos de um token, do mais novo para o mais velho. `from`/`to` em milissegundos. */
    query(mint, { from = -Infinity, to = Infinity, limit = 500 } = {}) {
      const list = series.get(mint) ?? [], out = [];
      for (let i = list.length - 1; i >= 0 && out.length < limit; i--) {
        const ms = Date.parse(list[i].at);
        if (ms > to) continue;
        if (ms < from) break;
        const { mint: _m, ...p } = list[i]; out.push(p);
      }
      return { points: out, firstAt: list[0]?.at ?? null, total: list.length };
    },
    /** Lê todos os tokens presentes num pedido só e guarda um ponto de cada leitura boa. */
    async sample(store, onchain) {
      const tokens = store.list().filter((t) => t.presence === 'present');
      const reads = await onchain.readMany(tokens);
      let recorded = 0;
      reads.forEach((r, i) => { if (r.state === 'ok' && this.record(tokens[i], r.snapshot)) recorded++; });
      return { tokens: tokens.length, recorded };
    },
  };
}
