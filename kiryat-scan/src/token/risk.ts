import type { Concentration, PermissionFinding, RiskIndicator, RiskInfo, Origin } from './types.ts';

export interface RiskInput {
  permissions: { findings: PermissionFinding[]; analyzed: boolean; reason?: string } | null;
  concentration: { value: Concentration; origin: Origin } | null;
  holdersComplete: boolean | null;
  holdersAvailable: boolean;
  totalSupplyKnown: boolean;
  liquidityUsd: string | null;
  poolSourceConfigured: boolean;
  poolsFound: number | null;
  mintedInWindow: boolean;
  thresholds: { top1Elevated: number; top1Caution: number; top10Caution: number; lowLiquidityUsd: number };
}

export const DISCLAIMER = 'Este módulo descreve fatos técnicos e a origem de cada dado. Ele NÃO afirma que um token é seguro, legítimo ou lastreado: a existência de um token na blockchain não prova nada sobre o emissor, e a ausência de indicadores não significa segurança.';

const TITLES: Record<string, string> = {
  mint: 'Emissão adicional possível', freeze: 'Congelamento de contas possível', pause: 'Transferências podem ser pausadas', blacklist: 'Lista de bloqueio de endereços', upgrade: 'Lógica atualizável (proxy)',
  fees: 'Taxas ajustáveis', 'trading-restriction': 'Restrições de negociação ajustáveis', 'permanent-delegate': 'Delegado permanente pode mover tokens de qualquer conta', 'transfer-hook': 'Programa executado em toda transferência', close: 'Mint pode ser fechado', other: 'Outras capacidades administrativas',
};

export function buildRisk(i: RiskInput): RiskInfo {
  const out: RiskIndicator[] = [];
  const push = (x: RiskIndicator): void => { out.push(x); };
  if (!i.permissions) push({ id: 'permissions-unavailable', level: 'info', title: 'Permissões administrativas não analisadas', detail: 'Sem análise, nada pode ser dito sobre mint, freeze, pausa, bloqueio ou upgrade. Isto NÃO indica ausência de risco.', origin: 'unavailable', evidence: null });
  else if (!i.permissions.analyzed) push({ id: 'permissions-unavailable', level: 'info', title: 'Permissões administrativas não analisadas', detail: `${i.permissions.reason ?? 'análise indisponível'}. Isto NÃO indica ausência de risco.`, origin: 'unavailable', evidence: null });
  else for (const f of i.permissions.findings) {
    if (f.capability === 'ownership') {
      if (f.status === 'renounced') push({ id: 'ownership-renounced', level: 'info', title: 'Owner renunciado', detail: 'owner() aponta para o endereço zero. Isso não elimina outros papéis de acesso nem proxies.', origin: f.origin, evidence: f.evidence });
      else if (f.status === 'active') push({ id: 'ownership-active', level: 'info', title: 'Contrato com owner ativo', detail: `Controlado por ${f.holder}.`, origin: f.origin, evidence: f.evidence });
      continue;
    }
    if (f.status === 'not-detected' || f.status === 'unknown') continue;
    if (f.status === 'renounced') { push({ id: `${f.capability}-renounced`, level: 'info', title: `${TITLES[f.capability] ?? f.capability}: sem autoridade`, detail: 'A rede indica que a autoridade correspondente não existe mais.', origin: f.origin, evidence: f.evidence }); continue; }
    const level = f.capability === 'permanent-delegate' ? 'elevated' : 'caution';
    push({ id: `${f.capability}-${f.status}`, level, title: TITLES[f.capability] ?? f.capability, detail: f.status === 'active' ? `Controle ativo${f.holder ? ` por ${f.holder}` : ''}.` : 'A capacidade existe no código; quem a controla não foi determinado.', origin: f.origin, evidence: f.evidence });
  }
  const c = i.concentration;
  if (c) {
    const t1 = c.value.excludingLabeled?.top1Pct ?? c.value.top1Pct;
    const t10 = c.value.excludingLabeled?.top10Pct ?? c.value.top10Pct;
    const scope = c.value.excludingLabeled ? 'excluindo endereços rotulados (queima, pools, corretoras, bloqueados)' : 'considerando todas as carteiras listadas (podem incluir pools, corretoras e contratos)';
    if (t1 !== null && t1 >= i.thresholds.top1Elevated) push({ id: 'concentration-top1', level: 'elevated', title: 'Uma única carteira concentra grande parte do supply', detail: `${t1}% do supply total, ${scope}.`, origin: c.origin === 'onchain' ? 'estimated' : c.origin, evidence: `limite do Kiryat: ≥ ${i.thresholds.top1Elevated}% (heurística)` });
    else if (t1 !== null && t1 >= i.thresholds.top1Caution) push({ id: 'concentration-top1', level: 'caution', title: 'Concentração relevante em uma carteira', detail: `${t1}% do supply total, ${scope}.`, origin: c.origin === 'onchain' ? 'estimated' : c.origin, evidence: `limite do Kiryat: ≥ ${i.thresholds.top1Caution}% (heurística)` });
    if (t10 !== null && t10 >= i.thresholds.top10Caution) push({ id: 'concentration-top10', level: 'caution', title: 'As 10 maiores carteiras concentram a maior parte do supply', detail: `${t10}% do supply total, ${scope}.`, origin: c.origin === 'onchain' ? 'estimated' : c.origin, evidence: `limite do Kiryat: ≥ ${i.thresholds.top10Caution}% (heurística)` });
  }
  if (i.holdersAvailable && i.holdersComplete === false) push({ id: 'holders-partial', level: 'info', title: 'Lista de holders parcial', detail: 'A lista cobre apenas parte do supply; concentrações reais podem ser diferentes.', origin: 'estimated', evidence: null });
  if (!i.holdersAvailable) push({ id: 'holders-unavailable', level: 'info', title: 'Holders não disponíveis', detail: 'Sem lista de holders, a concentração não foi avaliada. Isto NÃO indica ausência de concentração.', origin: 'unavailable', evidence: null });
  if (!i.totalSupplyKnown) push({ id: 'supply-unknown', level: 'info', title: 'Supply total não obtido', detail: 'O contrato/mint não retornou supply legível.', origin: 'unavailable', evidence: null });
  if (i.poolSourceConfigured) {
    if (i.poolsFound === 0) push({ id: 'no-pools', level: 'info', title: 'Nenhuma pool identificada pela fonte configurada', detail: 'Isto reflete a cobertura da fonte de terceiros, não prova que não exista liquidez.', origin: 'third-party', evidence: null });
    else if (i.liquidityUsd !== null && Number(i.liquidityUsd) < i.thresholds.lowLiquidityUsd) push({ id: 'low-liquidity', level: 'caution', title: 'Liquidez informada baixa', detail: `US$ ${i.liquidityUsd} somados nas pools informadas por terceiros.`, origin: 'third-party', evidence: `limite do Kiryat: < US$ ${i.thresholds.lowLiquidityUsd} (heurística)` });
  }
  if (i.mintedInWindow) push({ id: 'recent-mints', level: 'info', title: 'Houve emissões na janela analisada', detail: 'Eventos de mint foram observados na janela inspecionada.', origin: 'onchain', evidence: null });
  const order = { elevated: 0, caution: 1, info: 2 } as const;
  out.sort((a, b) => order[a.level] - order[b.level]);
  const notEvaluated = [
    'Legitimidade do emissor, identidade da equipe e reputação',
    'Lastro e reservas (não verificáveis on-chain por este módulo)',
    'Auditorias e revisão do código-fonte (só capacidades detectáveis são listadas; a lógica não é lida)',
    'Simulação de compra e venda (honeypot) e taxas efetivamente cobradas',
    'Tokens que copiam nome ou símbolo de outros (nome e símbolo são autodeclarados pelo contrato)',
    'Risco regulatório e jurídico',
    ...(!i.poolSourceConfigured ? ['Liquidez e pools (nenhuma fonte configurada)'] : []),
  ];
  const el = out.filter((x) => x.level === 'elevated').length, ca = out.filter((x) => x.level === 'caution').length;
  return {
    indicators: out, notEvaluated, disclaimer: DISCLAIMER,
    summary: `${el} indicador(es) de atenção elevada e ${ca} de cautela entre os fatos técnicos verificados. Não é um veredito: itens não avaliados estão listados abaixo.`,
  };
}
