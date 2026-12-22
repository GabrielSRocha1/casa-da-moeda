#!/usr/bin/env node
// Verificação AO VIVO (somente leitura): lê os mints reais na rede e as fontes de preço públicas reais.
// Usa um registro EM MEMÓRIA que é descartado ao final — nada é gravado, assinado ou publicado.
// O emissor criado aqui NÃO é verificado (sem domínio nem assinatura de carteira): o esperado é que os tokens
// fiquem "pending_verification" com o bloqueio ISSUER_CONTROL_NOT_PROVEN — provar o contrário exige a carteira real.
//
// Uso: KIRYAT_RPC_SOLANA=https://... node scripts/smoke-live.js [--json]
import fs from 'node:fs';
import { createKiryat, Store } from '../src/index.js';
import { createChainReaders } from '../src/chain/readers.js';
import { geckoTerminalSource, dexScreenerSource } from '../src/price.js';

const targets = JSON.parse(fs.readFileSync(new URL('../config/smoke-targets.json', import.meta.url), 'utf8'));
const rpc = (process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com').split(',').map((s) => s.trim()).filter(Boolean);
const k = createKiryat({
  store: new Store(), chainReaders: createChainReaders({ rpcUrls: { [targets.network]: rpc } }),
  priceSources: [geckoTerminalSource(), dexScreenerSource()],
});
const ACTOR = 'smoke-live';
const issuer = k.issuers.create({ name: 'Verificação ao vivo (descartável)', authorizedNetworks: [targets.network] }, ACTOR);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const out = []; let failed = false;

for (const tk of targets.tokens) {
  const row = { symbol: tk.symbol, address: tk.address };
  try {
    // supply digitado de propósito como "0": a verificação tem de substituí-lo pelo lido da rede
    const t = k.tokens.register({ issuerId: issuer.id, network: targets.network, address: tk.address, name: tk.name, symbol: tk.symbol, decimals: tk.decimals, totalSupplyRaw: '0' }, ACTOR);
    const c = await k.tokens.verifyContract(t.key, ACTOR);
    const after = k.tokens.getByKey(t.key);
    const promo = k.tokens.promote(t.key, ACTOR);
    Object.assign(row, {
      contract: c.status, standard: c.standard, mismatches: c.mismatches,
      onchain: { name: c.observed.name, symbol: c.observed.symbol, decimals: c.observed.decimals, supplyRaw: c.observed.totalSupplyRaw, slot: c.observed.observedAt?.slot ?? null, metadataSource: c.observed.metadata?.source ?? null, metadataUri: c.observed.metadata?.uri ?? null, mutable: c.observed.metadata?.mutable ?? null },
      authorities: c.observed.authorities, control: c.control,
      registrySupplyRaw: after.totalSupplyRaw, supplySource: after.supplySource?.source ?? null,
      promotion: promo, status: k.tokens.effectiveStatus(k.tokens.getByKey(t.key)),
      verdict: k.tokens.checkCandidate({ network: targets.network, address: tk.address }).verdict,
    });
    const ok = c.status === 'verified' && after.totalSupplyRaw === c.observed.totalSupplyRaw && after.totalSupplyRaw !== '0'
      && promo.promoted === false && promo.blockers.includes('ISSUER_CONTROL_NOT_PROVEN') && row.verdict === 'registered_unverified';
    if (!ok) { row.error = 'resultado diferente do esperado'; failed = true; }
    const price = await k.price.refresh(t.key, ACTOR);
    row.price = {
      queried: price.sourcesQueried,
      usable: (price.usable ?? []).map((q) => ({ id: q.source, price: q.price, liquidityUsd: q.liquidityUsd ?? null, pool: q.poolAddress ?? null })),
      excluded: (price.excluded ?? []).map((q) => ({ id: q.source, reason: [q.reason, q.detail ?? q.error].filter(Boolean).join(' — ') })),
    };
    row.publicPrice = k.price.publicView ? k.price.publicView(t.key) : null;
  } catch (e) { row.error = `${e.code ?? 'ERRO'}: ${e.message}`; failed = true; }
  out.push(row);
  await sleep(1500);
}

if (process.argv.includes('--json')) console.log(JSON.stringify(out, null, 2));
else for (const r of out) {
  console.log(`== ${r.symbol} ${r.address} — ${r.error ? 'FALHOU: ' + r.error : 'ok'}`);
  if (!r.onchain) continue;
  console.log(`   rede: ${r.standard} · nome "${r.onchain.name}" · símbolo "${r.onchain.symbol}" · decimais ${r.onchain.decimals} · supply ${r.onchain.supplyRaw} (slot ${r.onchain.slot}) · metadados: ${r.onchain.metadataSource} · mutável: ${r.onchain.mutable}`);
  console.log(`   autoridades: ${JSON.stringify(r.authorities)}`);
  console.log(`   contrato: ${r.contract} · divergências: ${r.mismatches.length} · supply do registro: ${r.registrySupplyRaw} (${r.supplySource})`);
  console.log(`   controle do emissor: ${r.control.proven ? 'PROVADO' : 'não provado (' + r.control.reason + ')'} · status: ${r.status} · bloqueios: ${r.promotion.blockers.join(', ')} · veredito público: ${r.verdict}`);
  if (r.price) console.log(`   preço (fontes consultadas: ${r.price.queried}): ${[...r.price.usable.map((s) => `${s.id}=${s.price} USD (liquidez ${s.liquidityUsd})`), ...r.price.excluded.map((s) => `${s.id}: descartada (${s.reason})`)].join(' · ') || 'nenhuma cotação'}`);
}
process.exit(failed ? 1 : 0);
