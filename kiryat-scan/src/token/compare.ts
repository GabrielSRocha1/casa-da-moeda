import { ChainIntelError, isChainError } from '../model/errors.ts';
import type { TokenIntelligence } from './service.ts';
import type { CapabilityId, CompareCell, CompareRow, Comparison, Fact, TokenProfile } from './types.ts';

export const MAX_COMPARE = 5;
const STATUS_PT: Record<string, string> = { active: 'ativo', present: 'presente (controle não determinado)', renounced: 'sem autoridade/renunciado', 'not-detected': 'não detectado', unknown: 'desconhecido' };
const CAPS: [CapabilityId, string][] = [['mint', 'Emissão (mint)'], ['freeze', 'Congelamento'], ['pause', 'Pausa'], ['blacklist', 'Lista de bloqueio'], ['upgrade', 'Upgrade/proxy'], ['ownership', 'Owner'], ['fees', 'Taxas'], ['trading-restriction', 'Restrições de negociação'], ['permanent-delegate', 'Delegado permanente'], ['transfer-hook', 'Transfer hook']];

/** "rede:id" separados por vírgula. */
export function parseItems(text: string): { network: string; id: string }[] {
  const items = text.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const i = x.indexOf(':');
    if (i < 1 || i === x.length - 1) throw new ChainIntelError('invalid_input', `item "${x.slice(0, 60)}" deve ter o formato rede:id`);
    return { network: x.slice(0, i), id: x.slice(i + 1) };
  });
  if (items.length < 2) throw new ChainIntelError('invalid_input', 'informe ao menos 2 tokens para comparar');
  if (items.length > MAX_COMPARE) throw new ChainIntelError('invalid_input', `no máximo ${MAX_COMPARE} tokens por comparação`);
  const seen = new Set<string>();
  for (const it of items) { const k = `${it.network}:${it.id.toLowerCase()}`; if (seen.has(k)) throw new ChainIntelError('invalid_input', 'tokens repetidos na comparação'); seen.add(k); }
  return items;
}

const cell = (f: Fact<unknown> | undefined, text: string | null): CompareCell => ({ origin: f?.origin ?? 'unavailable', text: f && f.origin !== 'unavailable' ? text : null, source: f?.source ?? null });
const num = (n: number | null | undefined, suffix = ''): string | null => (n === null || n === undefined ? null : `${n}${suffix}`);

export async function compareTokens(svc: TokenIntelligence, items: { network: string; id: string }[], now: () => number = Date.now): Promise<Comparison> {
  const results = await Promise.all(items.map(async (it) => {
    try { return { it, p: await svc.profile(it.network, it.id), err: null as { code: string; message: string } | null }; }
    catch (e) { return { it, p: null as TokenProfile | null, err: isChainError(e) ? { code: e.code, message: e.message } : { code: 'unexpected', message: 'falha ao analisar o token' } }; }
  }));
  const ps = results.map((r) => r.p);
  const row = (key: string, label: string, group: string, f: (p: TokenProfile) => CompareCell): CompareRow => {
    const cells = ps.map((p) => (p ? f(p) : { origin: 'unavailable' as const, text: null, source: null }));
    const texts = new Set(cells.filter((c) => c.text !== null).map((c) => c.text));
    return { key, label, group, cells, differs: texts.size > 1 || (texts.size === 1 && cells.some((c) => c.text === null)) };
  };
  const rows: CompareRow[] = [
    row('symbol', 'Símbolo (autodeclarado)', 'Identidade', (p) => cell(p.identity.symbol, p.identity.symbol.value)),
    row('name', 'Nome (autodeclarado)', 'Identidade', (p) => cell(p.identity.name, p.identity.name.value)),
    row('standard', 'Padrão', 'Identidade', (p) => cell(p.identity.standard, p.identity.standard.value)),
    row('decimals', 'Decimais', 'Identidade', (p) => cell(p.identity.decimals, num(p.identity.decimals.value))),
    row('total', 'Supply total', 'Supply', (p) => cell(p.supply.total, p.supply.total.value?.value ?? null)),
    row('burned', 'Em endereços de queima', 'Supply', (p) => cell(p.supply.burned, p.supply.burned.value?.value ?? null)),
    row('circulating', 'Supply circulante', 'Supply', (p) => cell(p.supply.circulating, p.supply.circulating.value ? `${p.supply.circulating.value.amount.value}${p.supply.circulating.value.method === 'upper-bound' ? ' (limite superior)' : ''}` : null)),
    row('holders', 'Holders', 'Holders', (p) => cell(p.holders.count, num(p.holders.count.value, p.holders.count.origin === 'estimated' ? '+' : ''))),
    row('top1', 'Maior carteira (% do supply)', 'Holders', (p) => cell(p.holders.concentration, num(p.holders.concentration.value?.top1Pct, '%'))),
    row('top10', '10 maiores (% do supply)', 'Holders', (p) => cell(p.holders.concentration, num(p.holders.concentration.value?.top10Pct, '%'))),
    row('n50', 'Carteiras para > 50% do supply', 'Holders', (p) => cell(p.holders.concentration, num(p.holders.concentration.value?.holdersFor50Pct))),
    row('price', 'Preço', 'Mercado', (p) => cell(p.market.price, p.market.price.value ? `US$ ${p.market.price.value.value}` : null)),
    row('mcap', 'Capitalização (estimada)', 'Mercado', (p) => cell(p.market.marketCap, p.market.marketCap.value ? `US$ ${p.market.marketCap.value.value}` : null)),
    row('fdv', 'Valor totalmente diluído (estimado)', 'Mercado', (p) => cell(p.market.fullyDilutedValue, p.market.fullyDilutedValue.value ? `US$ ${p.market.fullyDilutedValue.value.value}` : null)),
    row('liq', 'Liquidez informada', 'Mercado', (p) => cell(p.market.liquidity, p.market.liquidity.value ? `US$ ${p.market.liquidity.value.value}` : null)),
    row('pools', 'Pools identificadas', 'Mercado', (p) => cell(p.market.pools, num(p.market.pools.value?.length))),
    row('buys', 'Compras / vendas (24h)', 'Mercado', (p) => cell(p.market.tradeActivity, p.market.tradeActivity.value ? `${p.market.tradeActivity.value.buys ?? '—'} / ${p.market.tradeActivity.value.sells ?? '—'}` : null)),
    ...CAPS.map(([c, label]) => row(`perm-${c}`, label, 'Permissões administrativas', (p) => {
      const f = p.permissions.value?.findings.find((x) => x.capability === c);
      return cell(p.permissions, f ? `${STATUS_PT[f.status] ?? f.status}${f.holder ? ` — ${f.holder}` : ''}` : p.permissions.value ? 'não detectado' : null);
    })),
    row('risk-elev', 'Indicadores de atenção elevada', 'Indicadores técnicos', (p) => cell(p.risk, num(p.risk.value?.indicators.filter((i) => i.level === 'elevated').length))),
    row('risk-caut', 'Indicadores de cautela', 'Indicadores técnicos', (p) => cell(p.risk, num(p.risk.value?.indicators.filter((i) => i.level === 'caution').length))),
  ];
  return {
    generatedAt: new Date(now()).toISOString(),
    tokens: results.map((r) => ({ network: r.it.network, id: r.p?.id ?? r.it.id, symbol: r.p?.identity.symbol.value ?? null, name: r.p?.identity.name.value ?? null, error: r.err })),
    rows,
    notes: [
      'A comparação não ordena, pontua nem classifica tokens: cada célula mantém a origem do dado (on-chain, terceiros, estimado ou indisponível).',
      'Células vazias significam dado indisponível, não valor zero nem ausência de risco.',
      'Valores de redes diferentes podem ter semânticas diferentes (decimais, modelo de conta, padrão de token).',
      'Mesmo nome ou símbolo não significa mesmo ativo: nomes são autodeclarados e podem ser copiados.',
    ],
  };
}
