#!/usr/bin/env node
// SMOKE AO VIVO das provas estruturais: lê cofres REAIS do verum_protocol na rede e mostra cada checagem.
// Somente leitura. Uso: node scripts/smoke-control-proofs.js [rede:mint ...]
//   Sem argumentos, descobre os cofres existentes na própria rede (getProgramAccounts pelo discriminador da conta Pool).
import crypto from 'node:crypto';
import { SolanaReader } from '../src/chain/readers.js';
import { base58Encode } from '../src/core/crypto.js';
import { DEFAULT_VAULT_PROGRAMS, verifyVaultPda } from '../src/chain/control-proofs.js';
const RPC = { solana: (process.env.KIRYAT_RPC_SOLANA ?? 'https://api.mainnet-beta.solana.com').split(','), 'solana-devnet': (process.env.KIRYAT_RPC_SOLANA_DEVNET ?? 'https://api.devnet.solana.com').split(',') };
const reader = new SolanaReader({ rpcUrls: RPC });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const disc = base58Encode(crypto.createHash('sha256').update('account:Pool').digest().subarray(0, 8));
async function discover(network, limit = 2) {
  const out = [];
  for (const prog of DEFAULT_VAULT_PROGRAMS[network] ?? []) {
    const r = await (await fetch(RPC[network][0], { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getProgramAccounts', params: [prog.programId, { encoding: 'base64', dataSlice: { offset: 72, length: 32 }, filters: [{ memcmp: { offset: 0, bytes: disc } }] }] }) })).json();
    for (const a of (r.result ?? []).slice(0, limit)) out.push({ network, mint: base58Encode(Buffer.from(a.account.data[0], 'base64')), expectedPool: a.pubkey });
  }
  return out;
}
let targets = process.argv.slice(2).map((a) => { const i = a.indexOf(':'); return { network: a.slice(0, i), mint: a.slice(i + 1) }; });
if (!targets.length) for (const n of Object.keys(DEFAULT_VAULT_PROGRAMS)) { try { targets.push(...await discover(n)); } catch (e) { console.log(`descoberta em ${n} falhou: ${e.message}`); } await sleep(1500); }
if (!targets.length) { console.log('nenhum cofre encontrado'); process.exit(1); }
for (const t of targets) {
  try {
    const obs = await reader.readToken({ network: t.network, address: t.mint });
    await sleep(1200);
    const r = await verifyVaultPda(reader, { network: t.network, mint: t.mint, authorities: obs.authorities });
    console.log(`== ${t.network}:${t.mint} — ${r.applicable ? (r.ok ? 'ESTRUTURA CONFERIDA' : 'ESTRUTURA NÃO CONFERIDA') : 'sem cofre (' + r.reason + ')'}`);
    console.log(`   token: "${obs.name}" (${obs.symbol}) · supply ${obs.totalSupplyRaw} · mintAuthority ${obs.authorities.mintAuthority} · updateAuthority ${obs.authorities.updateAuthority}`);
    if (r.applicable) {
      console.log(`   cofre derivado: ${r.pool} (bump ${r.bump})${t.expectedPool ? ' · confere com a conta real: ' + (t.expectedPool === r.pool) : ''} · slot ${r.slot}`);
      for (const c of r.checks) console.log(`   ${c.ok ? 'ok  ' : 'FALHA'} ${c.name}${c.ok || !c.detail ? '' : ' ' + JSON.stringify(c.detail)}`);
      if (r.ok) console.log(`   administrador do cofre: ${r.controller} · transferência pendente: ${r.pendingController ?? 'nenhuma'}\n   programa atualizável: ${r.programUpgrade?.upgradeable} · autoridade de atualização: ${r.programUpgrade?.upgradeAuthority}`);
      if (!r.ok || (t.expectedPool && t.expectedPool !== r.pool)) process.exitCode = 1;
      console.log('   controle do emissor: NÃO avaliado aqui — exige o administrador ser carteira assinada de um emissor cadastrado.');
    }
  } catch (e) { console.log(`== ${t.network}:${t.mint} — ERRO ${e.code ?? ''} ${e.message}`); process.exitCode = 1; }
  await sleep(1500);
}
