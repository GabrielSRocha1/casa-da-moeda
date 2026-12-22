import { Keypair, PublicKey } from '@solana/web3.js';
import { METADATA_PROGRAM, POOL_ACCOUNT_SIZE, POOL_DISCRIMINATOR, TOKEN_PROGRAM, deriveAddresses, type ChainRead, type RawAccount } from '../src/modules/globaldata/core.js';

// ───────────────────────── contas on-chain de teste (mesmo layout binário das reais) ─────────────────────────
export const PROGRAM = '2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG';
export const USDC = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'; // dólar de teste oficial da devnet
export const key = (): string => Keypair.generate().publicKey.toBase58();
const pk = (s: string): Buffer => new PublicKey(s).toBuffer();
const u64 = (v: bigint): Buffer => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };

export interface Shape {
  supply?: bigint; locked?: bigint; reserve?: bigint; decimals?: number; quoteMint?: string; quoteDecimals?: number; initialPrice?: bigint;
  completed?: boolean; paused?: boolean; frozen?: boolean; name?: string; symbol?: string;
}
export function mintAccount(supply: bigint, decimals: number): RawAccount {
  const d = Buffer.alloc(82); d.writeBigUInt64LE(supply, 36); d[44] = decimals; d[45] = 1;
  return { owner: TOKEN_PROGRAM, data: d };
}
export function tokenAccount(mint: string, owner: string, amount: bigint, state = 1, program = TOKEN_PROGRAM): RawAccount {
  const d = Buffer.alloc(165); pk(mint).copy(d, 0); pk(owner).copy(d, 32); d.writeBigUInt64LE(amount, 64); d[108] = state;
  return { owner: program, data: d };
}
export function poolAccount(mint: string, s: Required<Pick<Shape, 'quoteMint' | 'quoteDecimals' | 'decimals' | 'initialPrice' | 'completed' | 'paused'>>, a: ReturnType<typeof deriveAddresses>, owner = PROGRAM): RawAccount {
  const d = Buffer.alloc(POOL_ACCOUNT_SIZE); Buffer.from(POOL_DISCRIMINATOR).copy(d, 0);
  pk(key()).copy(d, 8); pk(mint).copy(d, 72); pk(s.quoteMint).copy(d, 104); pk(a.tokenVault).copy(d, 136); pk(a.quoteVault).copy(d, 168);
  d[200] = s.decimals; d[201] = s.quoteDecimals; u64(s.initialPrice).copy(d, 218); d[326] = s.completed ? 1 : 0; d[335] = s.paused ? 1 : 0;
  return { owner, data: d };
}
export function metadataAccount(mint: string, name: string, symbol: string): RawAccount {
  const str = (s: string, size: number): Buffer => { const b = Buffer.alloc(4 + size); b.writeUInt32LE(size, 0); b.write(s, 4); return b; };
  return { owner: METADATA_PROGRAM, data: Buffer.concat([Buffer.from([4]), pk(key()), pk(mint), str(name, 32), str(symbol, 10), str('https://example.org/m.json', 200)]) };
}
/** Leitura completa e coerente de um cofre. 1 token = 1 USDC de preço inicial, 6 casas dos dois lados. */
export function chain(mint: string, s: Shape = {}, slot = 100): ChainRead {
  const a = deriveAddresses(PROGRAM, mint);
  const f = { supply: 1_000_000_000n, locked: 900_000_000n, reserve: 100_000_000n, decimals: 6, quoteMint: USDC, quoteDecimals: 6, initialPrice: 1_000_000n * 1_000_000_000n, completed: false, paused: false, frozen: false, name: 'Token Teste', symbol: 'TST', ...s };
  return {
    slot, mint: mintAccount(f.supply, f.decimals), pool: poolAccount(mint, f, a), tokenVault: tokenAccount(mint, a.pool, f.locked, f.frozen ? 2 : 1),
    quoteVault: tokenAccount(f.quoteMint, a.pool, f.reserve), metadata: metadataAccount(mint, f.name, f.symbol),
  };
}
