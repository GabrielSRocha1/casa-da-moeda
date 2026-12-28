/**
 * Kiryat Global Price na MAINNET: conferência (padrão) e configuração (só com --enviar).
 *
 *   cd backend
 *   KIRYAT_MAINNET_RPC=<rpc> node --import tsx ../integracao/kiryat-price-mainnet.mts            # só lê e simula; não envia nada
 *   ... KIRYAT_MAINNET_AUTHORITY_KEYPAIR=<arquivo> node --import tsx ../integracao/kiryat-price-mainnet.mts --enviar
 *
 * Sem --enviar NENHUMA transação é enviada: o script lê os cofres reais, refaz as validações que o programa faz e, se o
 * programa já estiver publicado, simula as instruções. Serve como conferência ANTES do deploy (o programa pode nem existir).
 *
 * Com --enviar (transações reais, pagas em SOL): cria a configuração (uma vez) e registra os mints, conferindo cada
 * resultado na rede antes de seguir. Quem assina é a carteira do responsável, que precisa ser o upgrade authority do
 * programa. O programa de cofre gravado na configuração NÃO pode ser trocado depois; por isso ele é fixo aqui.
 *
 * Variáveis:
 *   KIRYAT_MAINNET_RPC                 obrigatória. Use um RPC dedicado; a URL não é impressa.
 *   KIRYAT_PRICE_PROGRAM_ID            endereço do kiryat_price na mainnet (obrigatória depois do deploy).
 *   KIRYAT_PRICE_AUTHORITY             endereço público da carteira do responsável (para simular sem a chave).
 *   KIRYAT_MAINNET_AUTHORITY_KEYPAIR   arquivo da carteira (formato do solana-keygen). Só é lido com --enviar.
 *   KIRYAT_PRICE_MINTS                 mints separados por vírgula (padrão: USDV e TRC).
 *   KIRYAT_PRICE_MAX_AGE_SLOTS         idade máxima do dado, em slots (padrão 300 ≈ 2 min; 25 a 216000).
 *
 * O script não lê backend/.env e não grava nem imprime chave nenhuma.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, TransactionMessage, VersionedTransaction, type TransactionInstruction } from '@solana/web3.js';
import { OFFICIAL_USD_MINTS, POOL_ACCOUNT_SIZE, compute, deriveAddresses, type ChainRead } from '../backend/src/modules/globaldata/core.js';
import { BPF_LOADER_UPGRADEABLE, configAddress, decodeConfig, decodeFeed, feedAddress, initializeConfigInstruction, programErrorName, registerMintInstruction } from '../backend/src/modules/globaldata/feed.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAINNET_GENESIS = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
/** verum_protocol na mainnet. Fica gravado na configuração para sempre (não há instrução que troque). */
const VAULT_PROGRAM = 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn';
const USD_MINTS = Object.keys(OFFICIAL_USD_MINTS.mainnet!);
const DEFAULT_MINTS = ['tPsdSUwE37dJvtK7bjgbsFPxK5MeYmxyKzwvKXHJDAC', 'DHSNvLabxdNCio9FatjA3fR9FfeHioYZ8yhf1FeaPBMK'];

const SEND = process.argv.includes('--enviar');
const RPC = process.env.KIRYAT_MAINNET_RPC;
const PRICE = process.env.KIRYAT_PRICE_PROGRAM_ID?.trim() || null;
const MINTS = (process.env.KIRYAT_PRICE_MINTS ?? DEFAULT_MINTS.join(',')).split(',').map((s) => s.trim()).filter(Boolean);
const MAX_AGE = Number(process.env.KIRYAT_PRICE_MAX_AGE_SLOTS ?? 300);
const stop = (msg: string): never => { console.error(msg); process.exit(2); };
if (!RPC) stop('Defina KIRYAT_MAINNET_RPC.');
if (!Number.isInteger(MAX_AGE) || MAX_AGE < 25 || MAX_AGE > 216_000) stop('KIRYAT_PRICE_MAX_AGE_SLOTS deve ser um inteiro de 25 a 216000.');
const isKey = (s: string): boolean => { try { return new PublicKey(s).toBase58() === s; } catch { return false; } };
for (const k of [...MINTS, ...(PRICE ? [PRICE] : [])]) if (!isKey(k)) stop(`Endereço inválido: ${k}`);
if (!MINTS.length) stop('Nenhum mint informado.');

let signer: Keypair | null = null;
if (SEND) {
  const file = process.env.KIRYAT_MAINNET_AUTHORITY_KEYPAIR;
  if (!file || !existsSync(file)) stop('Com --enviar, KIRYAT_MAINNET_AUTHORITY_KEYPAIR precisa apontar para o arquivo da carteira.');
  signer = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file!, 'utf8'))));
}
const AUTHORITY = signer?.publicKey.toBase58() ?? (process.env.KIRYAT_PRICE_AUTHORITY?.trim() || null);
if (AUTHORITY && !isKey(AUTHORITY)) stop('KIRYAT_PRICE_AUTHORITY inválida.');
if (SEND && !PRICE) stop('Com --enviar, defina KIRYAT_PRICE_PROGRAM_ID (o endereço do programa já publicado na mainnet).');

const conn = new Connection(RPC!, 'confirmed');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const evidence: Record<string, unknown>[] = [];
const sigs: Record<string, string> = {};
const check = (label: string, ok: boolean, detail = ''): boolean => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); evidence.push({ check: label, ok, detail }); if (!ok) failed++; return ok; };
const info = (text: string) => console.log(`     ${text}`);
const raw = (a: { owner: PublicKey; data: Uint8Array } | null) => (a ? { owner: a.owner.toBase58(), data: new Uint8Array(a.data) } : null);
const account = async (address: string) => { await sleep(400); return raw(await conn.getAccountInfo(new PublicKey(address), 'confirmed')); };
const finish = (): never => {
  if (SEND || Object.keys(sigs).length) {
    const dir = path.join(ROOT, 'integracao', 'evidencias');
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `kiryat-price-mainnet-${new Date().toISOString().slice(0, 10)}.json`);
    writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), program: PRICE, vaultProgram: VAULT_PROGRAM, authority: AUTHORITY, mints: MINTS, signatures: sigs, checks: evidence }, null, 2));
    console.log(`\nevidência gravada em ${path.relative(ROOT, file)}`);
  }
  console.log(failed ? `\n${failed} verificação(ões) falharam.` : '\nTodas as verificações passaram.');
  process.exit(failed ? 1 : 0);
};

console.log(SEND ? '=== MODO ENVIO: transações REAIS na mainnet ===' : '=== MODO CONFERÊNCIA: nada é enviado ===');

// ───── 1) rede ─────
const genesis = await conn.getGenesisHash();
if (!check('o RPC é da Solana mainnet', genesis === MAINNET_GENESIS, genesis === MAINNET_GENESIS ? '' : `genesis ${genesis}`)) finish();
check('programa do cofre (verum_protocol) existe e é executável', !!(await conn.getAccountInfo(new PublicKey(VAULT_PROGRAM)))?.executable, VAULT_PROGRAM);

// ───── 2) cofres reais: as mesmas validações que o programa faz em register_mint/update ─────
const direct = new Map<string, NonNullable<ReturnType<typeof compute>['raw']>>();
const vaultOf = (mint: string) => { const a = deriveAddresses(VAULT_PROGRAM, mint); return { mint, pool: a.pool, tokenVault: a.tokenVault, quoteVault: a.quoteVault }; };
const readChain = async (mint: string): Promise<ChainRead> => {
  await sleep(400);
  const a = deriveAddresses(VAULT_PROGRAM, mint);
  const r = await conn.getMultipleAccountsInfoAndContext([a.mint, a.pool, a.tokenVault, a.quoteVault, a.metadata].map((k) => new PublicKey(k)), 'confirmed');
  return { slot: r.context.slot, mint: raw(r.value[0] ?? null), pool: raw(r.value[1] ?? null), tokenVault: raw(r.value[2] ?? null), quoteVault: raw(r.value[3] ?? null), metadata: raw(r.value[4] ?? null) };
};
const bump = (seeds: Uint8Array[]): number => PublicKey.findProgramAddressSync(seeds, new PublicKey(VAULT_PROGRAM))[1];
const text = (s: string) => new TextEncoder().encode(s);
for (const mint of MINTS) {
  console.log(`\nmint ${mint}`);
  const read = await readChain(mint);
  const c = compute(VAULT_PROGRAM, mint, read, { cluster: 'mainnet' });
  const bad = c.checks.filter((k) => !k.ok && k.name !== 'metadata_valid').map((k) => k.name);
  if (!check('cofre validado (dono, layout, mint e endereços derivados)', !!c.raw && !bad.length, bad.join(', ') || `${c.symbol ?? '?'} · slot ${read.slot}`)) continue;
  direct.set(mint, c.raw!);
  // O programa confere os três bumps gravados no cofre (bytes 384 a 386); o leitor em TypeScript não. Conferidos aqui.
  const p = read.pool!.data, pool = new PublicKey(c.proofAccounts.pool).toBytes();
  check('bumps gravados no cofre são os canônicos (o programa depende deles)', p.length >= POOL_ACCOUNT_SIZE && p[384] === bump([text('mf_pool'), new PublicKey(mint).toBytes()]) && p[385] === bump([text('token_vault'), pool]) && p[386] === bump([text('quote_vault'), pool]), `tamanho ${p.length}`);
  check('casas decimais dentro do limite do programa (até 12) e iguais às do mint', (c.decimals ?? 99) <= 12 && (c.reserveDecimals ?? 99) <= 12 && p[200] === c.decimals);
  check('reserva em dólar oficial (USDC/USDT da mainnet)', !!c.reserveAsset && USD_MINTS.includes(c.proofAccounts.reserveMint ?? ''), `${c.reserveAsset ?? 'não oficial'} ${c.proofAccounts.reserveMint}`);
  info(`o feed gravaria: total ${c.raw!.totalSupply} · travado ${c.raw!.lockedInPool} · circulante ${c.raw!.circulating} · reserva ${c.raw!.reserve} (unidades mínimas) · cobertura ${c.coverageBps === null ? '—' : Number(c.coverageBps) / 100 + '%'} · status ${c.status}${c.statusReason ? ' (' + c.statusReason + ')' : ''}`);
}

// ───── 3) programa kiryat_price ─────
console.log('\nprograma kiryat_price');
if (!PRICE) { info('KIRYAT_PRICE_PROGRAM_ID não informado: conferência dos cofres concluída; nada mais a verificar antes do deploy.'); finish(); }
const program = await conn.getAccountInfo(new PublicKey(PRICE!));
if (!program?.executable) {
  if (SEND) check('programa publicado na mainnet e executável', false, PRICE!);
  else info(`${PRICE} ainda NÃO está publicado na mainnet. Conferência dos cofres concluída; publique o programa e rode de novo.`);
  finish();
}
check('programa publicado na mainnet e executável', true, PRICE!);
const programData = PublicKey.findProgramAddressSync([new PublicKey(PRICE!).toBytes()], new PublicKey(BPF_LOADER_UPGRADEABLE))[0];
const pd = (await conn.getAccountInfo(programData))?.data;
const upgradeAuthority = pd && pd.length >= 45 && pd.readUInt32LE(0) === 3 && pd[12] === 1 ? new PublicKey(pd.subarray(13, 45)).toBase58() : null;
info(`quem pode atualizar o programa (upgrade authority): ${upgradeAuthority ?? 'ninguém (programa imutável)'}`);

const cfgRead = async () => decodeConfig(PRICE!, await account(configAddress(PRICE!)));
let cfg = await cfgRead();
const plan: { label: string; ix: TransactionInstruction }[] = [];
if (cfg) {
  check('configuração existente aponta para o cofre da mainnet', cfg.vaultProgram === VAULT_PROGRAM, cfg.vaultProgram);
  check('configuração existente aceita só USDC/USDT da mainnet', cfg.usdMints.length > 0 && cfg.usdMints.every((m) => USD_MINTS.includes(m)), cfg.usdMints.join(', '));
  info(`autoridade ${cfg.authority} · idade máxima ${cfg.maxAgeSlots} slots · atualização aberta: ${cfg.openUpdates} · feeds ${cfg.feedCount}`);
  if (AUTHORITY) check('a carteira informada é a autoridade da configuração', cfg.authority === AUTHORITY, cfg.authority);
} else {
  info('configuração ainda não existe: será criada.');
  if (!upgradeAuthority) { check('o programa tem upgrade authority (sem ela a configuração nunca poderá ser criada)', false); finish(); }
  if (AUTHORITY) {
    check('a carteira informada é o upgrade authority (só ela cria a configuração)', upgradeAuthority === AUTHORITY, `upgrade authority ${upgradeAuthority}`);
    plan.push({ label: 'initialize_config', ix: initializeConfigInstruction(PRICE!, AUTHORITY, { authority: AUTHORITY, vaultProgram: VAULT_PROGRAM, usdMints: USD_MINTS, maxAgeSlots: MAX_AGE }) });
  }
}
const feedRead = async (mint: string) => { const addr = feedAddress(PRICE!, mint); return decodeFeed(PRICE!, addr, await account(addr)); };
const missing: string[] = [];
for (const mint of MINTS) {
  const feed = await feedRead(mint);
  if (feed) info(`feed de ${mint} já registrado (status ${feed.status}, slot ${feed.slot}).`);
  else if (direct.has(mint)) { missing.push(mint); if (AUTHORITY) plan.push({ label: `register_${mint.slice(0, 6)}`, ix: registerMintInstruction(PRICE!, AUTHORITY, vaultOf(mint)) }); }
  else info(`feed de ${mint} NÃO será registrado: o cofre não passou na conferência.`);
}
if (!plan.length) { info(cfg && !missing.length ? 'Nada a fazer: configuração e feeds já existem.' : AUTHORITY ? 'Nada a enviar.' : `Falta ${cfg ? '' : 'criar a configuração e '}registrar ${missing.length} mint(s). Informe KIRYAT_PRICE_AUTHORITY para simular.`); finish(); }
console.log(`\nplano: ${plan.map((s) => s.label).join(' → ')}`);
if (AUTHORITY) info(`saldo da carteira ${AUTHORITY}: ${(await conn.getBalance(new PublicKey(AUTHORITY))) / LAMPORTS_PER_SOL} SOL`);

// ───── 4) simulação (sem assinatura; nada é enviado) ─────
const message = async (ixs: TransactionInstruction[]) => new VersionedTransaction(new TransactionMessage({ payerKey: new PublicKey(AUTHORITY!), recentBlockhash: (await conn.getLatestBlockhash('confirmed')).blockhash, instructions: ixs }).compileToV0Message());
const sim = await conn.simulateTransaction(await message(plan.map((s) => s.ix)), { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' });
const simError = sim.value.err ? programErrorName([JSON.stringify(sim.value.err), ...(sim.value.logs ?? [])].join('\n')) ?? JSON.stringify(sim.value.err) : null;
check('simulação do plano inteiro na mainnet', !simError, simError ?? `${sim.value.unitsConsumed ?? '?'} unidades de computação`);
if (simError) for (const l of (sim.value.logs ?? []).slice(-8)) info(l);
if (!SEND || failed) { if (SEND) console.log('\nEnvio cancelado: há verificação falhando.'); finish(); }

// ───── 5) envio, uma instrução por vez, conferindo o resultado antes de seguir ─────
const send = async (label: string, ix: TransactionInstruction): Promise<void> => {
  const tx = await message([ix]);
  tx.sign([signer!]);
  const sig = await conn.sendTransaction(tx);
  const bh = await conn.getLatestBlockhash('confirmed');
  const r = await conn.confirmTransaction({ signature: sig, ...bh }, 'confirmed');
  if (r.value.err) throw new Error(`${label} recusada: ${JSON.stringify(r.value.err)}`);
  sigs[label] = sig;
  console.log(`enviada ${label}: ${sig}`);
};
try {
  for (const step of plan) {
    await send(step.label, step.ix);
    await sleep(1500);
    if (step.label === 'initialize_config') {
      cfg = await cfgRead();
      if (!check('configuração gravada como pedido', !!cfg && cfg.authority === AUTHORITY && cfg.vaultProgram === VAULT_PROGRAM && cfg.usdMints.length === USD_MINTS.length && cfg.usdMints.every((m) => USD_MINTS.includes(m)) && cfg.maxAgeSlots === MAX_AGE, cfg ? `idade máxima ${cfg.maxAgeSlots} slots, atualização aberta: ${cfg.openUpdates}` : 'não encontrada')) break;
    } else {
      const mint = missing.find((m) => step.label === `register_${m.slice(0, 6)}`)!;
      const feed = await feedRead(mint), now = (await compute(VAULT_PROGRAM, mint, await readChain(mint), { cluster: 'mainnet' })).raw;
      // Uma compra ou venda entre o registro e esta leitura muda travado/reserva; o supply total não.
      check(`feed de ${mint.slice(0, 6)}… gravado e igual à leitura direta do cofre`, !!feed && !!now && feed.totalSupply === now.totalSupply && feed.lockedInPool === now.lockedInPool && feed.circulating === now.circulating && feed.reserveUsd === now.reserve,
        feed ? `status ${feed.status}${feed.statusReason ? ' (' + feed.statusReason + ')' : ''} · circulante ${feed.circulating} · reserva ${feed.reserveUsd}` : 'não encontrado');
    }
  }
} catch (e) {
  check('envio', false, String((e as Error).message).slice(0, 200));
}
finish();
