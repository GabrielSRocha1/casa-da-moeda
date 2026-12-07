// Oráculo M-de-N do lastro bancário (PROMPT_MESTRE v6, seção 9).
//
// Cada operador tem sua própria chave Ed25519 (aqui em arquivo/base58; em
// produção, KMS/HSM de responsáveis diferentes). O oráculo NÃO decide quanto
// liberar nem altera saldo: só assina o relatório comprovado pelo provider.
//
// A mensagem assinada é EXATAMENTE os bytes Borsh do relatório que o contrato
// reconstrói com `report.try_to_vec()` — obtidos de `ix.data.slice(8)` da
// instrução submit_attestation (descartado o discriminador de 8 bytes). Assim o
// match on-chain é byte-a-byte, sem reimplementar Borsh no TypeScript.

import { readFileSync } from 'node:fs';
import { Ed25519Program, Keypair, type TransactionInstruction } from '@solana/web3.js';
import { ed25519 } from '@noble/curves/ed25519';
import bs58 from 'bs58';

/** Carrega um keypair de operador: arquivo (array JSON) ou base58. */
export function loadOperator(spec: string): Keypair {
  const s = spec.trim();
  if (s.startsWith('[')) return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(s) as number[]));
  // caminho de arquivo?
  if (s.includes('/') || s.includes('\\') || s.endsWith('.json')) {
    const raw = readFileSync(s, 'utf8').trim();
    return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[]));
  }
  return Keypair.fromSecretKey(bs58.decode(s));
}

export interface OracleConfig {
  /** Specs dos operadores (arquivo/base58). O 1º é o operador principal. */
  operators: string[];
  /** M assinaturas exigidas (deve casar com o threshold on-chain). */
  threshold: number;
}

/**
 * Conjunto de operadores. Produz as instruções Ed25519 nativas que atestam que
 * cada operador assinou a MESMA mensagem (os bytes Borsh do relatório).
 */
export class OracleSet {
  readonly operators: Keypair[];
  readonly threshold: number;

  constructor(cfg: OracleConfig) {
    this.operators = cfg.operators.map(loadOperator);
    this.threshold = cfg.threshold;
    if (this.operators.length === 0) throw new Error('Oráculo sem operadores: configure BANK_ORACLE_KEYS.');
    if (this.threshold < 1 || this.threshold > this.operators.length) {
      throw new Error(`Threshold ${this.threshold} inválido para ${this.operators.length} operador(es).`);
    }
  }

  get publicKeys(): string[] {
    return this.operators.map((k) => k.publicKey.toBase58());
  }

  /**
   * Assina `message` com os primeiros `threshold` operadores e devolve uma
   * instrução Ed25519 nativa por assinatura. O programa nativo verifica a
   * assinatura; o contrato confere pubkey ∈ oracle_set e mensagem == relatório.
   */
  signInstructions(message: Uint8Array): TransactionInstruction[] {
    return this.operators.slice(0, this.threshold).map((op) => {
      const signature = ed25519.sign(message, op.secretKey.slice(0, 32));
      return Ed25519Program.createInstructionWithPublicKey({
        publicKey: op.publicKey.toBytes(),
        message,
        signature,
      });
    });
  }
}
