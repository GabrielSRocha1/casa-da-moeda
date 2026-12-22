import { Connection, PublicKey } from '@solana/web3.js';
import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID, unpackMint } from '@solana/spl-token';
import type { KutrNetwork } from './kutr.js';

/**
 * Confere NA REDE um token recém-criado antes de qualquer coisa ser enviada ao Kiryat Ident.
 * Somente leitura, sempre no nível `finalized`. Nada do que o navegador declarou é tomado como verdade:
 * mint, programa do token, nome, símbolo, decimais, supply, metadados e cofre são lidos da blockchain.
 */
export interface CreationCheck {
  name: string;
  ok: boolean;
  detail?: string;
}
export type CreationInspection =
  /** A transação ainda não está finalizada (ou o RPC ainda não a enxerga). Tentar de novo depois. */
  | { state: 'not_finalized' }
  /** A transação/conta existe e NÃO serve como criação deste token. Definitivo. */
  | { state: 'invalid'; reason: string; checks: CreationCheck[] }
  | {
      state: 'finalized';
      checks: CreationCheck[];
      slot: number;
      /** Horário do bloco (on-chain); null quando o RPC não informa. */
      blockTime: Date | null;
      feePayer: string;
      tokenProgram: string;
      tokenStandard: 'SPL Token' | 'Token-2022';
      decimals: number;
      supplyRaw: string;
      mintAuthority: string | null;
      name: string | null;
      symbol: string | null;
      metadataUri: string | null;
      programId: string | null;
      poolAddress: string | null;
    };

export interface CreationInspector {
  inspect(input: { network: KutrNetwork; mintAddress: string; signature: string }): Promise<CreationInspection>;
}

const METADATA_PROGRAM = new PublicKey('metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s');
const POOL_SEED = Buffer.from('mf_pool');

/** Lê name/symbol/uri de uma conta Metaplex Token Metadata (borsh: key, updateAuthority, mint, 3 strings). */
export function parseMetaplexMetadata(data: Buffer): { name: string; symbol: string; uri: string } | null {
  try {
    let o = 1 + 32 + 32;
    const str = () => {
      const len = data.readUInt32LE(o);
      o += 4;
      if (len > 1024 || o + len > data.length) throw new Error('layout');
      const s = data.subarray(o, o + len).toString('utf8').replace(/\0+$/g, '').trim();
      o += len;
      return s;
    };
    return { name: str(), symbol: str(), uri: str() };
  } catch {
    return null;
  }
}

export class SolanaCreationInspector implements CreationInspector {
  private readonly conn: Pick<Connection, 'getTransaction' | 'getAccountInfo'>;
  private readonly programId: PublicKey | null;

  constructor(
    private readonly cfg: {
      /** Rede canônica que ESTE backend opera. Pedido para outra rede é recusado. */
      network: KutrNetwork;
      rpcUrl?: string;
      /** Programa do cofre (verum_protocol) desta rede. */
      programId?: string | null;
      connection?: Pick<Connection, 'getTransaction' | 'getAccountInfo'>;
    },
  ) {
    this.conn = cfg.connection ?? new Connection(cfg.rpcUrl!, 'finalized');
    this.programId = cfg.programId ? new PublicKey(cfg.programId) : null;
  }

  async inspect({ network, mintAddress, signature }: { network: KutrNetwork; mintAddress: string; signature: string }): Promise<CreationInspection> {
    const checks: CreationCheck[] = [];
    const check = (name: string, ok: boolean, detail?: string) => {
      checks.push({ name, ok, ...(detail ? { detail } : {}) });
      return ok;
    };
    const invalid = (reason: string): CreationInspection => ({ state: 'invalid', reason, checks });
    if (!check('network_matches_backend', network === this.cfg.network, network === this.cfg.network ? undefined : `${network} ≠ ${this.cfg.network}`)) return invalid('NETWORK_MISMATCH');
    const mint = new PublicKey(mintAddress);

    // 1) transação de criação FINALIZADA e sem erro
    const tx = await this.conn.getTransaction(signature, { commitment: 'finalized', maxSupportedTransactionVersion: 0 });
    if (!tx) return { state: 'not_finalized' };
    check('transaction_finalized', true, `slot ${tx.slot}`);
    if (!check('transaction_succeeded', !tx.meta?.err, tx.meta?.err ? JSON.stringify(tx.meta.err).slice(0, 120) : undefined)) return invalid('CREATION_TX_FAILED');
    const msg = tx.transaction.message;
    const keys = msg.getAccountKeys({ accountKeysFromLookups: tx.meta?.loadedAddresses ?? undefined });
    const all = Array.from({ length: keys.length }, (_, i) => keys.get(i)!.toBase58());
    const signers = all.slice(0, msg.header.numRequiredSignatures);
    // Na criação o mint é uma conta NOVA e por isso assina a transação: é o que distingue "criou" de "apenas mencionou".
    if (!check('mint_signed_creation', signers.includes(mintAddress))) return invalid('TX_DOES_NOT_CREATE_MINT');
    if (this.programId && !check('created_by_platform_program', all.includes(this.programId.toBase58()))) return invalid('TX_NOT_FROM_PLATFORM_PROGRAM');

    // 2) o mint existe e pertence a um programa de token reconhecido
    const acc = await this.conn.getAccountInfo(mint, 'finalized');
    if (!acc) return { state: 'not_finalized' }; // tx finalizada mas a conta ainda não chegou a este nó
    const isSpl = acc.owner.equals(TOKEN_PROGRAM_ID);
    const is2022 = acc.owner.equals(TOKEN_2022_PROGRAM_ID);
    if (!check('token_program_recognized', isSpl || is2022, acc.owner.toBase58())) return invalid('NOT_A_TOKEN_MINT');
    let info;
    try {
      info = unpackMint(mint, acc as any, acc.owner);
    } catch {
      check('mint_account_valid', false);
      return invalid('NOT_A_TOKEN_MINT');
    }
    if (!check('mint_account_valid', info.isInitialized)) return invalid('NOT_A_TOKEN_MINT');

    // 3) metadados on-chain (Metaplex). Sem eles não há nome/símbolo a registrar — quem decide é o chamador.
    const [mdPda] = PublicKey.findProgramAddressSync([Buffer.from('metadata'), METADATA_PROGRAM.toBuffer(), mint.toBuffer()], METADATA_PROGRAM);
    const mdAcc = await this.conn.getAccountInfo(mdPda, 'finalized');
    const md = mdAcc && mdAcc.owner.equals(METADATA_PROGRAM) ? parseMetaplexMetadata(mdAcc.data) : null;
    check('metadata_found', !!md);

    // 4) cofre da plataforma para este mint (PDA derivado; precisa existir e pertencer ao programa)
    let poolAddress: string | null = null;
    if (this.programId) {
      const [pool] = PublicKey.findProgramAddressSync([POOL_SEED, mint.toBuffer()], this.programId);
      const poolAcc = await this.conn.getAccountInfo(pool, 'finalized');
      if (check('vault_exists', !!poolAcc && poolAcc.owner.equals(this.programId))) poolAddress = pool.toBase58();
    }

    return {
      state: 'finalized',
      checks,
      slot: tx.slot,
      blockTime: typeof tx.blockTime === 'number' ? new Date(tx.blockTime * 1000) : null,
      feePayer: all[0]!,
      tokenProgram: acc.owner.toBase58(),
      tokenStandard: is2022 ? 'Token-2022' : 'SPL Token',
      decimals: info.decimals,
      supplyRaw: info.supply.toString(),
      mintAuthority: info.mintAuthority ? info.mintAuthority.toBase58() : null,
      name: md?.name || null,
      symbol: md?.symbol || null,
      metadataUri: md?.uri || null,
      programId: this.programId ? this.programId.toBase58() : null,
      poolAddress,
    };
  }
}
