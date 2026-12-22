/**
 * Catálogo de programas conhecidos da Solana. Serve para dar NOME ao que o índice já viu ser chamado: não prova nada sobre o programa.
 * Os endereços foram conferidos na mainnet (conta executável) em 2026-12-22. O operador pode acrescentar os seus.
 */
export type ProgramKind = 'system' | 'token' | 'metadata' | 'amm' | 'aggregator' | 'platform';
export interface KnownProgram { id: string; name: string; kind: ProgramKind }

export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';

export const KNOWN_PROGRAMS: readonly KnownProgram[] = [
  { id: SYSTEM_PROGRAM, name: 'System Program', kind: 'system' },
  { id: 'ComputeBudget111111111111111111111111111111', name: 'Compute Budget', kind: 'system' },
  { id: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr', name: 'Memo', kind: 'system' },
  { id: TOKEN_PROGRAM, name: 'SPL Token', kind: 'token' },
  { id: TOKEN_2022_PROGRAM, name: 'Token-2022', kind: 'token' },
  { id: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', name: 'Associated Token Account', kind: 'token' },
  { id: 'metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s', name: 'Metaplex Token Metadata', kind: 'metadata' },
  { id: '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8', name: 'Raydium AMM v4', kind: 'amm' },
  { id: 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C', name: 'Raydium CPMM', kind: 'amm' },
  { id: 'CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK', name: 'Raydium CLMM', kind: 'amm' },
  { id: 'whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc', name: 'Orca Whirlpool', kind: 'amm' },
  { id: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo', name: 'Meteora DLMM', kind: 'amm' },
  { id: 'Eo7WjKq67rjJQSZxS6z3YkapzY3eMj6Xy8X5EQVn5UaB', name: 'Meteora Pools', kind: 'amm' },
  { id: 'cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG', name: 'Meteora DAMM v2', kind: 'amm' },
  { id: 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA', name: 'Pump AMM', kind: 'amm' },
  { id: 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4', name: 'Jupiter Aggregator v6', kind: 'aggregator' },
  { id: 'DDR4rGVyqjJ9FnyCiXotAMqy7icCfdwvt9s2zZTHnwqn', name: 'Kiryat (verum_protocol, mainnet)', kind: 'platform' },
  { id: '2E4Dw57MUa4k4THvxvgYw5CKdL46hoqAR1vNqBzd5VRG', name: 'Kiryat (verum_protocol, devnet)', kind: 'platform' },
];

export class ProgramCatalog {
  private readonly m = new Map<string, KnownProgram>();
  constructor(extra: readonly KnownProgram[] = []) {
    for (const p of [...KNOWN_PROGRAMS, ...extra]) this.m.set(p.id, p);
  }
  get(id: string): KnownProgram | null { return this.m.get(id) ?? null; }
  /** Programas de infraestrutura: chamá-los não diz nada sobre o que a transação fez. */
  isInfra(id: string): boolean { const k = this.m.get(id)?.kind; return k === 'system' || k === 'token' || k === 'metadata'; }
  isAmm(id: string): boolean { return this.m.get(id)?.kind === 'amm'; }
}
export const DEFAULT_CATALOG = new ProgramCatalog();
