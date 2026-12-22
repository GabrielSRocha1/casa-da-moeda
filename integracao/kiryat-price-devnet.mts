/**
 * ENSAIO AO VIVO do programa kiryat_price na Solana DEVNET (transações de verdade).
 *
 *   cd backend && DOTENV_CONFIG_PATH=../integracao/.local/nao-existe.env node --import tsx ../integracao/kiryat-price-devnet.mts
 *
 * O que é real: o programa implantado na devnet, as contas dos cofres do verum_protocol na devnet e cada transação.
 * Quem assina: a carteira de TESTE da devnet que implantou o programa (lida de KIRYAT_DEVNET_AUTHORITY_KEYPAIR; padrão:
 * o id.json do WSL). Na devnet ela faz o papel da multisig. Uma segunda carteira, gerada aqui e descartável, faz o papel
 * de "qualquer pessoa" e de "autoridade errada". Nada toca mainnet. backend/.env NÃO é lido.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from '@solana/web3.js';
import bs58 from 'bs58';
import { POOL_ACCOUNT_SIZE, POOL_DISCRIMINATOR, compute, deriveAddresses, type ChainRead } from '../backend/src/modules/globaldata/core.js';
import {
  KIRYAT_PRICE_DEVNET, acceptAuthorityInstruction, configAddress, decodeConfig, decodeFeed, effectiveFeedStatus, feedAddress, initializeConfigInstruction, isFeedStale,
  programErrorName, proposeAuthorityInstruction, registerMintInstruction, setFeedActiveInstruction, updateConfigInstruction, updateInstruction, type PriceFeed,
} from '../backend/src/modules/globaldata/feed.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RPC = process.env.KIRYAT_DEVNET_RPC ?? 'https://api.devnet.solana.com';
const VAULT_PROGRAM = '2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG';
const PRICE = process.env.KIRYAT_PRICE_PROGRAM_ID ?? KIRYAT_PRICE_DEVNET;
const TEST_USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU';
const MAX_AGE = 300; // ~2 minutos
if (/mainnet/i.test(RPC)) { console.error('Este ensaio só roda na devnet.'); process.exit(2); }
if (existsSync(process.env.DOTENV_CONFIG_PATH ?? path.join(ROOT, 'backend', '.env'))) { console.error('Rode com DOTENV_CONFIG_PATH apontando para um arquivo inexistente.'); process.exit(2); }
const keyFile = process.env.KIRYAT_DEVNET_AUTHORITY_KEYPAIR ?? '\\\\wsl.localhost\\Ubuntu-24.04\\root\\.config\\solana\\id.json';
if (!existsSync(keyFile)) { console.error('Carteira de teste da devnet não encontrada (KIRYAT_DEVNET_AUTHORITY_KEYPAIR).'); process.exit(2); }
const admin = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(keyFile, 'utf8'))));
const stranger = Keypair.generate(); // descartável: "qualquer pessoa" / "autoridade errada"

const conn = new Connection(RPC, 'confirmed');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const evidence: Record<string, unknown>[] = [];
const sigs: Record<string, string> = {};
const check = (label: string, ok: boolean, detail = '') => { console.log(`${ok ? 'ok   ' : 'FALHA'} ${label}${detail ? ' — ' + detail : ''}`); evidence.push({ check: label, ok, detail }); if (!ok) failed++; };
const send = async (label: string, ixs: TransactionInstruction[], signers: Keypair[]): Promise<string> => {
  await sleep(700);
  const sig = await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: 'confirmed' });
  sigs[label] = sig;
  return sig;
};
/** Envia esperando RECUSA; devolve o nome do erro do programa (ou a mensagem crua). */
const rejected = async (ixs: TransactionInstruction[], signers: Keypair[]): Promise<string> => {
  await sleep(700);
  try { await sendAndConfirmTransaction(conn, new Transaction().add(...ixs), signers, { commitment: 'confirmed' }); return 'ACEITA'; } catch (e) {
    const text = [String((e as Error).message), ...(((e as { logs?: string[] }).logs) ?? [])].join('\n');
    return programErrorName(text) ?? (/already in use/i.test(text) ? 'AlreadyInUse' : /ConstraintSeeds|0x7d6/i.test(text) ? 'ConstraintSeeds' : text.slice(0, 160));
  }
};
const readFeed = async (mint: string): Promise<{ feed: PriceFeed | null; slot: number }> => {
  await sleep(500);
  const addr = feedAddress(PRICE, mint);
  const r = await conn.getAccountInfoAndContext(new PublicKey(addr), 'confirmed');
  return { slot: r.context.slot, feed: decodeFeed(PRICE, addr, r.value ? { owner: r.value.owner.toBase58(), data: new Uint8Array(r.value.data) } : null) };
};
const readChain = async (mint: string): Promise<ChainRead> => {
  await sleep(500);
  const a = deriveAddresses(VAULT_PROGRAM, mint);
  const r = await conn.getMultipleAccountsInfoAndContext([a.mint, a.pool, a.tokenVault, a.quoteVault, a.metadata].map((k) => new PublicKey(k)), 'confirmed');
  const acc = (i: number) => { const x = r.value[i]; return x ? { owner: x.owner.toBase58(), data: new Uint8Array(x.data) } : null; };
  return { slot: r.context.slot, mint: acc(0), pool: acc(1), tokenVault: acc(2), quoteVault: acc(3), metadata: acc(4) };
};
const vaultOf = (mint: string) => { const a = deriveAddresses(VAULT_PROGRAM, mint); return { mint, pool: a.pool, tokenVault: a.tokenVault, quoteVault: a.quoteVault }; };

console.log(`programa ${PRICE} · autoridade de teste ${admin.publicKey.toBase58()} · saldo ${(await conn.getBalance(admin.publicKey)) / LAMPORTS_PER_SOL} SOL`);
const prog = await conn.getAccountInfo(new PublicKey(PRICE));
check('programa implantado na devnet e executável', !!prog?.executable);
if (!prog?.executable) process.exit(1);

// cofres reais da devnet
const pools = await conn.getProgramAccounts(new PublicKey(VAULT_PROGRAM), { filters: [{ dataSize: POOL_ACCOUNT_SIZE }, { memcmp: { offset: 0, bytes: bs58.encode(Uint8Array.from(POOL_DISCRIMINATOR)) } }], dataSlice: { offset: 72, length: 64 } });
const vaults = pools.map((p) => ({ mint: new PublicKey(p.account.data.subarray(0, 32)).toBase58(), quote: new PublicKey(p.account.data.subarray(32, 64)).toBase58() })).sort((a, b) => a.mint.localeCompare(b.mint));
check('cofres do verum_protocol encontrados na devnet', vaults.length > 0, `${vaults.length}`);
console.log('     mints de reserva usados pelos cofres:', JSON.stringify([...new Set(vaults.map((v) => v.quote))]));

// carteira descartável recebe o mínimo para pagar taxas
await send('fund_stranger', [SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: stranger.publicKey, lamports: 0.02 * LAMPORTS_PER_SOL })], [admin]);

// ───── 1) configuração ─────
const cfgAddr = configAddress(PRICE);
const cfgRead = async () => { await sleep(500); const a = await conn.getAccountInfo(new PublicKey(cfgAddr), 'confirmed'); return decodeConfig(PRICE, a ? { owner: a.owner.toBase58(), data: new Uint8Array(a.data) } : null); };
let cfg = await cfgRead();
if (!cfg) {
  const err = await rejected([initializeConfigInstruction(PRICE, stranger.publicKey.toBase58(), { authority: stranger.publicKey.toBase58(), vaultProgram: VAULT_PROGRAM, usdMints: [TEST_USDC], maxAgeSlots: MAX_AGE })], [stranger]);
  check('quem não é o upgrade authority NÃO consegue criar a configuração', err === 'Unauthorized', err);
  await send('initialize_config', [initializeConfigInstruction(PRICE, admin.publicKey.toBase58(), { authority: admin.publicKey.toBase58(), vaultProgram: VAULT_PROGRAM, usdMints: [TEST_USDC], maxAgeSlots: MAX_AGE })], [admin]);
  cfg = await cfgRead();
} else console.log('     (configuração já existia de uma execução anterior)');
check('configuração gravada', !!cfg && cfg.authority === admin.publicKey.toBase58() && cfg.vaultProgram === VAULT_PROGRAM && cfg.usdMints.includes(TEST_USDC), cfg ? `idade máxima ${cfg.maxAgeSlots} slots, atualização aberta: ${cfg.openUpdates}` : '');
const again = await rejected([initializeConfigInstruction(PRICE, admin.publicKey.toBase58(), { authority: stranger.publicKey.toBase58(), vaultProgram: VAULT_PROGRAM, usdMints: [TEST_USDC], maxAgeSlots: MAX_AGE })], [admin]);
check('a configuração não pode ser criada de novo', again === 'AlreadyInUse', again);
await send('update_config_base', [updateConfigInstruction(PRICE, admin.publicKey.toBase58(), { usdMints: [TEST_USDC], maxAgeSlots: MAX_AGE, openUpdates: true })], [admin]);

// ───── 2) autoridade errada ─────
const target = vaults[0]!.mint, other = vaults[1]?.mint ?? vaults[0]!.mint;
const s = stranger.publicKey.toBase58(), a = admin.publicKey.toBase58();
check('autoridade errada não altera a configuração', (await rejected([updateConfigInstruction(PRICE, s, { usdMints: [s], maxAgeSlots: MAX_AGE, openUpdates: true })], [stranger])) === 'Unauthorized');
const unregistered = [];
for (const v of vaults) if (!(await readFeed(v.mint)).feed) unregistered.push(v.mint);
if (unregistered.length) check('autoridade errada não registra mint', (await rejected([registerMintInstruction(PRICE, s, vaultOf(unregistered[0]!))], [stranger])) === 'Unauthorized');
check('autoridade errada não propõe troca de autoridade', (await rejected([proposeAuthorityInstruction(PRICE, s, s)], [stranger])) === 'Unauthorized');
check('ninguém aceita autoridade sem proposta', (await rejected([acceptAuthorityInstruction(PRICE, s)], [stranger])) === 'NoPendingAuthority');

// ───── 3) conta falsa no registro ─────
if (unregistered.length && other !== unregistered[0]) {
  const m = unregistered[0]!, fake = vaultOf(vaults.find((v) => v.mint !== m)!.mint);
  const e1 = await rejected([registerMintInstruction(PRICE, a, { mint: m, pool: fake.pool, tokenVault: fake.tokenVault, quoteVault: fake.quoteVault })], [admin]);
  check('registro com o cofre de OUTRO mint é recusado', e1 === 'VaultMintMismatch', e1);
  const e2 = await rejected([registerMintInstruction(PRICE, a, { ...vaultOf(m), tokenVault: fake.tokenVault })], [admin]);
  check('registro com conta de tokens que não é a do cofre é recusado', e2 === 'AddressNotDerived', e2);
  const e3 = await rejected([registerMintInstruction(PRICE, a, { ...vaultOf(m), pool: admin.publicKey.toBase58() })], [admin]);
  check('registro com conta que não é do programa da plataforma é recusado', e3 === 'VaultWrongOwner', e3);
  const e4 = await rejected([registerMintInstruction(PRICE, a, { ...vaultOf(m), quoteVault: vaultOf(m).tokenVault })], [admin]);
  check('registro com a conta de reserva trocada é recusado', e4 === 'AddressNotDerived', e4);
}

// ───── 4) registro dos mints reais ─────
for (const m of unregistered) await send(`register_${m.slice(0, 6)}`, [registerMintInstruction(PRICE, a, vaultOf(m))], [admin]);
const feeds = new Map<string, PriceFeed>();
for (const v of vaults) { const r = await readFeed(v.mint); if (r.feed) feeds.set(v.mint, r.feed); }
check('todos os cofres da devnet têm feed registrado', feeds.size === vaults.length, `${feeds.size}/${vaults.length} (${unregistered.length} novos nesta execução)`);
check('registrar o mesmo mint de novo é recusado', (await rejected([registerMintInstruction(PRICE, a, vaultOf(target))], [admin])) === 'AlreadyInUse');

// ───── 5) atualização por qualquer carteira e conferência com a leitura direta ─────
for (const v of vaults) await send(`update_${v.mint.slice(0, 6)}`, [updateInstruction(PRICE, s, vaultOf(v.mint))], [stranger]);
check('qualquer carteira atualiza (só paga a taxa; não informa número)', true, `${vaults.length} feeds atualizados por ${s.slice(0, 6)}…`);
let equal = 0;
const table: Record<string, unknown>[] = [];
for (const v of vaults) {
  const { feed, slot } = await readFeed(v.mint);
  const c = compute(VAULT_PROGRAM, v.mint, await readChain(v.mint), { cluster: 'devnet' });
  if (!feed || !c.raw) continue;
  const same = feed.totalSupply === c.raw.totalSupply && feed.lockedInPool === c.raw.lockedInPool && feed.availableForSale === c.raw.availableForSale && feed.circulating === c.raw.circulating
    && feed.reserveUsd === c.raw.reserve && feed.coverageBps === c.coverageBps && feed.status === c.status && feed.statusReason === c.statusReason && feed.reserveMint === c.proofAccounts.reserveMint
    && feed.pool === c.proofAccounts.pool && feed.tokenVault === c.proofAccounts.tokenVault && feed.quoteVault === c.proofAccounts.quoteVault;
  if (same) equal++; else console.log('     divergência', v.mint, { feed, raw: c.raw, status: c.status, reason: c.statusReason });
  table.push({ mint: v.mint, symbol: c.symbol, feed: feed.address, status: effectiveFeedStatus(feed, slot), statusReason: feed.statusReason, totalSupply: feed.totalSupply.toString(), lockedInPool: feed.lockedInPool.toString(), circulating: feed.circulating.toString(), reserveUsd: feed.reserveUsd.toString(), coverageBps: feed.coverageBps?.toString() ?? null, redemptionValueUsdMicros: feed.redemptionValueUsdMicros?.toString() ?? null, slot: feed.slot });
  console.log(`     ${v.mint} ${String(c.symbol ?? '—').padEnd(6)} ${feed.status.padEnd(14)} ${String(feed.statusReason ?? '').padEnd(26)} circ ${feed.circulating} reserva ${feed.reserveUsd} cobertura ${feed.coverageBps ?? '—'} slot ${feed.slot}`);
}
check('o que o programa gravou é igual ao cálculo feito fora dele sobre as mesmas contas', equal === vaults.length, `${equal}/${vaults.length}`);
check('nenhum feed publica valor de resgate (o cofre cobra taxa na venda)', [...table].every((t) => t.redemptionValueUsdMicros === null && t.status !== 'COVERED'));

// ───── 6) conta falsa na atualização ─────
if (other !== target) {
  const o = vaultOf(other);
  const e1 = await rejected([updateInstruction(PRICE, s, { ...vaultOf(target), pool: o.pool, tokenVault: o.tokenVault, quoteVault: o.quoteVault })], [stranger]);
  check('atualização com as contas de OUTRO cofre é recusada', e1 === 'AccountMismatch', e1);
  const e2 = await rejected([updateInstruction(PRICE, s, { ...vaultOf(target), quoteVault: o.quoteVault })], [stranger]);
  check('atualização com a conta de reserva de outro cofre é recusada', e2 === 'AccountMismatch', e2);
  // mint de outro token com o feed deste: a PDA do feed não bate com o mint informado
  const ixBad = updateInstruction(PRICE, s, vaultOf(other)); ixBad.keys[2]!.pubkey = new PublicKey(feedAddress(PRICE, target));
  const e3 = await rejected([ixBad], [stranger]);
  check('atualização apontando o feed de um mint e as contas de outro é recusada', e3 === 'ConstraintSeeds', e3);
}

// ───── 7) atualização fechada: só a autoridade ─────
await send('close_updates', [updateConfigInstruction(PRICE, a, { usdMints: [TEST_USDC], maxAgeSlots: MAX_AGE, openUpdates: false })], [admin]);
check('com a atualização fechada, carteira comum é recusada', (await rejected([updateInstruction(PRICE, s, vaultOf(target))], [stranger])) === 'Unauthorized');
await send('update_by_authority', [updateInstruction(PRICE, a, vaultOf(target))], [admin]);
check('com a atualização fechada, a autoridade atualiza', true);
await send('reopen_updates', [updateConfigInstruction(PRICE, a, { usdMints: [TEST_USDC], maxAgeSlots: MAX_AGE, openUpdates: true })], [admin]);

// ───── 8) dólar oficial: trocar a lista muda o resultado sem ninguém digitar valor ─────
const withCirc = vaults.find((v) => { const f = feeds.get(v.mint); return f && f.circulating > 0n; });
if (withCirc && withCirc.quote !== TEST_USDC) {
  const before = (await readFeed(withCirc.mint)).feed!;
  check('reserva em mint não oficial: sem cobertura, sem reserva em dólar', before.statusReason === 'RESERVE_NOT_OFFICIAL_USD' && before.reserveUsd === 0n && before.coverageBps === null);
}

// ───── 9) desativar e reativar ─────
check('autoridade errada não desativa feed', (await rejected([setFeedActiveInstruction(PRICE, s, target, false)], [stranger])) === 'Unauthorized');
await send('deactivate', [setFeedActiveInstruction(PRICE, a, target, false)], [admin]);
const off = (await readFeed(target)).feed!;
check('feed desativado fica UNAVAILABLE e sem valores', off.status === 'UNAVAILABLE' && !off.active && off.coverageBps === null && off.redemptionValueUsdMicros === null, String(off.statusReason));
check('feed desativado não aceita atualização', (await rejected([updateInstruction(PRICE, s, vaultOf(target))], [stranger])) === 'FeedInactive');
await send('reactivate', [setFeedActiveInstruction(PRICE, a, target, true)], [admin]);
await send('update_after_reactivate', [updateInstruction(PRICE, s, vaultOf(target))], [stranger]);
check('feed reativado volta a ser calculado', (await readFeed(target)).feed!.status !== 'UNAVAILABLE');

// ───── 10) dado vencido ─────
await send('short_max_age', [updateConfigInstruction(PRICE, a, { usdMints: [TEST_USDC], maxAgeSlots: 25, openUpdates: true })], [admin]);
await send('update_short_age', [updateInstruction(PRICE, s, vaultOf(target))], [stranger]);
const fresh = await readFeed(target);
check('logo após atualizar, o dado é atual', !!fresh.feed && !isFeedStale(fresh.feed, fresh.slot), `idade ${fresh.slot - fresh.feed!.slot} de ${fresh.feed!.maxAgeSlots} slots`);
console.log('     aguardando ~20 s sem atualizar…');
await sleep(20_000);
const old = await readFeed(target);
check('sem atualização, o dado vence e passa a STALE', !!old.feed && isFeedStale(old.feed, old.slot) && effectiveFeedStatus(old.feed, old.slot) === 'STALE', `idade ${old.slot - old.feed!.slot} de ${old.feed!.maxAgeSlots} slots`);
await send('restore_max_age', [updateConfigInstruction(PRICE, a, { usdMints: [TEST_USDC], maxAgeSlots: MAX_AGE, openUpdates: true })], [admin]);
await send('update_restore', [updateInstruction(PRICE, s, vaultOf(target))], [stranger]);
const back = await readFeed(target);
check('uma atualização devolve o dado ao estado atual', !!back.feed && !isFeedStale(back.feed, back.slot) && back.feed.maxAgeSlots === MAX_AGE);

// ───── 10b) serviço atualizador do backend, com transação de verdade ─────
{
  const { PriceFeedService, RpcFeedChain } = await import('../backend/src/modules/globaldata/price-feed.js');
  const { createLogger } = await import('../backend/src/shared/logger.js');
  // a carteira descartável é a "carteira de taxa": não é autoridade de nada
  const svc = new PriceFeedService(createLogger('silent'), { priceProgram: PRICE, vaultProgram: VAULT_PROGRAM, cluster: 'devnet', chain: new RpcFeedChain(RPC, bs58.encode(stranger.secretKey)), cacheMs: 0 });
  await send('short_max_age_2', [updateConfigInstruction(PRICE, a, { usdMints: [TEST_USDC], maxAgeSlots: 25, openUpdates: true })], [admin]);
  await send('update_short_age_2', [updateInstruction(PRICE, s, vaultOf(target))], [stranger]);
  console.log('     aguardando ~25 s para o feed passar de metade da validade (leitura finalizada)…');
  await sleep(25_000);
  const beforeSlot = (await readFeed(target)).feed!.slot;
  const [res] = await svc.tick([target]);
  if (res?.signature) sigs.updater_tick = res.signature;
  check('o atualizador do backend percebe o feed envelhecendo e envia a atualização', res?.action === 'updated' && !!res.signature, JSON.stringify(res));
  await sleep(1500);
  const afterSlot = (await readFeed(target)).feed!.slot;
  check('a transação do atualizador avançou o slot do feed', afterSlot > beforeSlot, `${beforeSlot} → ${afterSlot}`);
  await send('restore_max_age_2', [updateConfigInstruction(PRICE, a, { usdMints: [TEST_USDC], maxAgeSlots: MAX_AGE, openUpdates: true })], [admin]);
  await send('update_restore_2', [updateInstruction(PRICE, s, vaultOf(target))], [stranger]);
  console.log('     aguardando ~20 s para a atualização finalizar…');
  await sleep(20_000);
  const [none] = await svc.tick([target]);
  check('feed em dia e igual ao cofre não gera transação (não gasta taxa à toa)', none?.action === 'in_sync', String(none?.action));
}

// ───── 11) troca de autoridade em duas etapas (ida e volta) ─────
await send('propose', [proposeAuthorityInstruction(PRICE, a, s)], [admin]);
const third = Keypair.generate();
check('proposta não muda a autoridade antes do aceite', (await cfgRead())!.authority === a && (await cfgRead())!.pendingAuthority === s);
await send('fund_third', [SystemProgram.transfer({ fromPubkey: admin.publicKey, toPubkey: third.publicKey, lamports: 0.005 * LAMPORTS_PER_SOL })], [admin]);
check('carteira que não é a proposta não consegue aceitar', (await rejected([acceptAuthorityInstruction(PRICE, third.publicKey.toBase58())], [third])) === 'NoPendingAuthority');
await send('accept', [acceptAuthorityInstruction(PRICE, s)], [stranger]);
check('após o aceite a autoridade é a nova', (await cfgRead())!.authority === s);
check('a autoridade antiga perde o poder', (await rejected([updateConfigInstruction(PRICE, a, { usdMints: [TEST_USDC], maxAgeSlots: MAX_AGE, openUpdates: true })], [admin])) === 'Unauthorized');
await send('propose_back', [proposeAuthorityInstruction(PRICE, s, a)], [stranger]);
await send('accept_back', [acceptAuthorityInstruction(PRICE, a)], [admin]);
const end = (await cfgRead())!;
check('autoridade devolvida à carteira de teste original', end.authority === a && end.pendingAuthority === null && end.openUpdates && end.maxAgeSlots === MAX_AGE, `${end.feedCount} feeds`);

// evidência (endereços públicos e assinaturas; nenhuma chave)
const outDir = path.join(ROOT, 'integracao', 'evidencias'); mkdirSync(outDir, { recursive: true });
const file = path.join(outDir, `kiryat-price-devnet-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(file, JSON.stringify({ generatedAt: new Date().toISOString(), network: 'solana-devnet', program: PRICE, config: { ...end, feedCount: end.feedCount.toString() }, feeds: table, transactions: sigs, checks: evidence }, null, 2) + '\n');
console.log(`\n${failed ? `✖ ${failed} verificação(ões) falharam` : '✔ todas as verificações passaram'} — ${Object.keys(sigs).length} transações — evidência em ${path.relative(ROOT, file)}`);
process.exit(failed ? 1 : 0);
