// Provas de controle verificáveis DIRETO NA REDE (Solana), além da assinatura de carteira:
//   - PDA: programa identificado, endereço derivado, conta pertencente ao programa e estado conferido. Um PDA não tem chave
//     privada e nunca assina; o que se prova é a ESTRUTURA on-chain e quem o programa reconhece como administrador.
//   - Multisig: programa, signatários e limiar lidos da conta.
// Nada aqui aceita declaração de quem cadastra: toda entrada é lida do nó. Layout desconhecido = prova NÃO concluída.
import crypto from 'node:crypto';
import { base58Decode, base58Encode } from '../core/crypto.js';
import { findProgramAddress } from './solana-pda.js';

export const SPL_TOKEN_PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'];
export const UPGRADEABLE_LOADER = 'BPFLoaderUpgradeab1e11111111111111111111111';

/**
 * Programas de cofre reconhecidos, por rede. Só entra aqui programa cujo código e layout foram conferidos.
 * `verum_protocol` (cofre de supply fixo): conta `Pool`, PDA ["mf_pool", mint]; layout conferido contra as contas reais
 * de mainnet e devnet em 2026-12-22.
 */
export const DEFAULT_VAULT_PROGRAMS = {
  solana: [{ id: 'verum_vault', programId: 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn' }],
  'solana-devnet': [{ id: 'verum_vault', programId: '2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG' }],
};

const VERUM_POOL = {
  seed: Buffer.from('mf_pool'),
  discriminator: crypto.createHash('sha256').update('account:Pool').digest().subarray(0, 8), // Anchor
  minLen: 8 + 32 * 6 + 2, // discriminador + 6 chaves + 2 bytes de decimais (o restante não é usado aqui)
  off: { authority: 8, pendingAuthority: 40, tokenMint: 72, quoteMint: 104, tokenVault: 136, quoteVault: 168 },
};
const ZERO_KEY = '11111111111111111111111111111111';
const key = (buf, off) => base58Encode(buf.subarray(off, off + 32));

/** Autoridade de atualização de um programa (carregador atualizável). Devolve null se o programa não for atualizável. */
export async function readProgramUpgradeAuthority(reader, network, programId) {
  const prog = await reader.readAccountRaw({ network, address: programId });
  if (!prog || !prog.executable) return { ok: false, reason: 'PROGRAM_NOT_EXECUTABLE' };
  if (prog.owner !== UPGRADEABLE_LOADER) return { ok: true, upgradeable: false, loader: prog.owner, upgradeAuthority: null };
  if (prog.data.length < 36 || prog.data.readUInt32LE(0) !== 2) return { ok: false, reason: 'PROGRAM_LAYOUT_UNKNOWN' };
  const programData = key(prog.data, 4);
  const pd = await reader.readAccountRaw({ network, address: programData, dataLength: 45 });
  if (!pd || pd.owner !== UPGRADEABLE_LOADER || pd.data.length < 13 || pd.data.readUInt32LE(0) !== 3) return { ok: false, reason: 'PROGRAMDATA_LAYOUT_UNKNOWN' };
  const has = pd.data[12] === 1;
  if (has && pd.data.length < 45) return { ok: false, reason: 'PROGRAMDATA_LAYOUT_UNKNOWN' };
  return { ok: true, upgradeable: has, loader: prog.owner, programData, upgradeAuthority: has ? key(pd.data, 13) : null, lastDeploySlot: pd.data.readBigUInt64LE(4).toString() };
}

/**
 * Prova por PDA de um cofre reconhecido. `authorities` são as autoridades do mint JÁ lidas da rede pelo leitor.
 * Devolve sempre a lista de checagens (cada uma com ok/detalhe) para que a evidência seja auditável.
 */
export async function verifyVaultPda(reader, { network, mint, authorities, programs = DEFAULT_VAULT_PROGRAMS }) {
  const candidates = programs[network] ?? [];
  if (!candidates.length) return { applicable: false, reason: 'NO_VAULT_PROGRAM_FOR_NETWORK' };
  let mintBytes;
  try { mintBytes = Buffer.from(base58Decode(mint)); } catch { return { applicable: false, reason: 'INVALID_MINT' }; }
  for (const prog of candidates) {
    const derived = findProgramAddress([VERUM_POOL.seed, mintBytes], prog.programId);
    if (!derived) continue;
    const acc = await reader.readAccountRaw({ network, address: derived.address });
    if (!acc) continue; // este mint não tem cofre neste programa
    const checks = [];
    const check = (name, ok, detail = null) => { checks.push({ name, ok: !!ok, detail }); return !!ok; };
    let structural = true;
    structural = check('account_owned_by_program', acc.owner === prog.programId, { owner: acc.owner, expected: prog.programId }) && structural;
    const layoutOk = acc.data.length >= VERUM_POOL.minLen && acc.data.subarray(0, 8).equals(VERUM_POOL.discriminator);
    structural = check('account_layout_recognized', layoutOk, { length: acc.data.length }) && structural;
    if (!structural) return { applicable: true, ok: false, program: prog, pool: derived.address, bump: derived.bump, checks, slot: acc.slot, reason: 'PDA_STRUCTURE_NOT_VERIFIED' };
    const tokenMint = key(acc.data, VERUM_POOL.off.tokenMint);
    structural = check('pool_state_points_to_mint', tokenMint === mint, { tokenMint }) && structural;
    structural = check('mint_authority_revoked', !authorities?.mintAuthority, { mintAuthority: authorities?.mintAuthority ?? null }) && structural;
    // A autoridade de metadados deve ser o próprio cofre (ou nenhuma): assim nenhuma carteira avulsa reescreve a identidade.
    const ua = authorities?.updateAuthority ?? null;
    structural = check('metadata_authority_is_pool_or_none', ua === null || ua === derived.address, { updateAuthority: ua }) && structural;
    const upg = await readProgramUpgradeAuthority(reader, network, prog.programId);
    structural = check('program_is_executable', upg.ok, upg.ok ? null : { reason: upg.reason }) && structural;
    const pending = key(acc.data, VERUM_POOL.off.pendingAuthority);
    return {
      applicable: true, ok: structural, program: prog, pool: derived.address, bump: derived.bump, checks, slot: acc.slot,
      controller: key(acc.data, VERUM_POOL.off.authority),
      pendingController: pending === ZERO_KEY ? null : pending,
      tokenVault: key(acc.data, VERUM_POOL.off.tokenVault), quoteVault: key(acc.data, VERUM_POOL.off.quoteVault), quoteMint: key(acc.data, VERUM_POOL.off.quoteMint),
      // Risco que precisa aparecer: quem pode trocar o código do programa.
      programUpgrade: upg.ok ? { upgradeable: upg.upgradeable, upgradeAuthority: upg.upgradeAuthority, lastDeploySlot: upg.lastDeploySlot ?? null } : null,
      reason: structural ? null : 'PDA_STRUCTURE_NOT_VERIFIED',
    };
  }
  return { applicable: false, reason: 'NO_VAULT_ACCOUNT_FOR_MINT' };
}

/** Multisig nativo do SPL Token (conta de 355 bytes: m, n, inicializada, até 11 signatários). */
export async function readSplMultisig(reader, { network, address }) {
  const acc = await reader.readAccountRaw({ network, address });
  if (!acc || !SPL_TOKEN_PROGRAMS.includes(acc.owner) || acc.data.length !== 355) return null;
  const m = acc.data[0]; const n = acc.data[1]; const initialized = acc.data[2] === 1;
  if (!initialized || n < 1 || n > 11 || m < 1 || m > n) return null;
  const signers = [];
  for (let i = 0; i < n; i++) signers.push(key(acc.data, 3 + i * 32));
  return { kind: 'spl_token_multisig', program: acc.owner, address, threshold: m, signers, slot: acc.slot };
}

/** O limiar é atingido só por carteiras que o emissor provou controlar por ASSINATURA. */
export function multisigSatisfiedBy(multisig, signedWallets) {
  const matched = multisig.signers.filter((s) => signedWallets.has(s));
  return { satisfied: matched.length >= multisig.threshold, matched, missing: Math.max(0, multisig.threshold - matched.length) };
}

/**
 * Confere a transação de criação declarada: finalizada, sem erro, envolvendo o programa e o mint.
 * Quem pagou a taxa é o deployer técnico; o criador declarado precisa ter ASSINADO a transação.
 */
export async function verifyCreationTx(reader, { network, signature, mint, programId, creatorWallet }) {
  const tx = await reader.readTransaction({ network, signature });
  if (!tx) return { ok: false, reason: 'CREATION_TX_NOT_FINALIZED_OR_NOT_FOUND' };
  if (tx.err) return { ok: false, reason: 'CREATION_TX_FAILED', slot: tx.slot };
  const keys = new Map(tx.accountKeys.map((k) => [k.pubkey, k]));
  if (!keys.has(mint)) return { ok: false, reason: 'CREATION_TX_DOES_NOT_INVOLVE_MINT', slot: tx.slot };
  if (programId && !keys.has(programId)) return { ok: false, reason: 'CREATION_TX_DOES_NOT_INVOLVE_PROGRAM', slot: tx.slot };
  const feePayer = tx.accountKeys[0]?.pubkey ?? null;
  const signers = tx.accountKeys.filter((k) => k.signer).map((k) => k.pubkey);
  return { ok: true, slot: tx.slot, blockTime: tx.blockTime ?? null, feePayer, signers, creatorSigned: creatorWallet ? signers.includes(creatorWallet) : null };
}
