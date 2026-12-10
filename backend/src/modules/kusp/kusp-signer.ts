import { createHash } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519';
import bs58 from 'bs58';

/**
 * Assinador Ed25519 do KUSP — assina publicações do oráculo de preço e relatórios
 * de prova de reservas. A MESMA stack criptográfica do oráculo de lastro bancário
 * existente (@noble/curves), sem dependência nova.
 *
 * Sem chave configurada (KUSP_ORACLE_SECRET_KEY), o protocolo continua operando,
 * mas publica dados como NÃO assinados — o nível de verificação exposto ao público
 * reflete isso ("declarado"). Nunca se fabrica assinatura.
 */
export class KuspSigner {
  private readonly secret: Uint8Array;
  readonly publicKeyBase58: string;

  constructor(secretKey: string) {
    const seed = decodeSeed(secretKey);
    if (seed.length !== 32) throw new Error('KUSP_ORACLE_SECRET_KEY deve ser uma seed Ed25519 de 32 bytes (hex de 64 chars ou base58)');
    this.secret = seed;
    this.publicKeyBase58 = bs58.encode(ed25519.getPublicKey(seed));
  }

  /** sha256 hex do payload canônico. */
  static hash(payload: string): string {
    return createHash('sha256').update(payload, 'utf8').digest('hex');
  }

  /** Assina o payload canônico (string JSON estável) e devolve a assinatura em hex. */
  sign(payload: string): { payloadHash: string; signature: string; signerPubkey: string } {
    const payloadHash = KuspSigner.hash(payload);
    const signature = Buffer.from(ed25519.sign(Buffer.from(payloadHash, 'hex'), this.secret)).toString('hex');
    return { payloadHash, signature, signerPubkey: this.publicKeyBase58 };
  }

  /** Verifica uma assinatura produzida por sign() (usado nos testes e por integradores). */
  static verify(payloadHash: string, signatureHex: string, signerPubkeyBase58: string): boolean {
    try {
      return ed25519.verify(Buffer.from(signatureHex, 'hex'), Buffer.from(payloadHash, 'hex'), bs58.decode(signerPubkeyBase58));
    } catch {
      return false;
    }
  }
}

function decodeSeed(raw: string): Uint8Array {
  const s = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Uint8Array.from(Buffer.from(s, 'hex'));
  return bs58.decode(s);
}

/**
 * Serialização JSON canônica (chaves ordenadas) — garante que assinatura e
 * verificação usem exatamente os mesmos bytes, independente da ordem de inserção.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}
