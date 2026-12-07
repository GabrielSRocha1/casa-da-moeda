// Provider Adapter do lastro bancário (PROMPT_MESTRE v6, seção 9).
//
// Abstrai a fonte do saldo em dólares. Duas implementações:
//  - MockProvider: saldo configurável em memória — para desenvolvimento e para
//    você ver o fluxo no localhost SEM depender do Pluggy real.
//  - PluggyProvider (esqueleto): lê a credencial do cofre, autentica, confere o
//    status do item e devolve só saldo elegível (D+0, dólar). Marcado como TODO
//    de integração porque exige credenciais de sandbox reais e o cofre KMS.
//
// REGRA: o provider NUNCA inventa saldo. Campo ausente/ambíguo → exclui.
// O oráculo (oracle.ts) é quem assina; o provider só transmite dado comprovado.

import { createHash } from 'node:crypto';

/** Documento do titular devolvido pelo banco, normalizado para só dígitos. */
export function onlyDigits(doc: string): string {
  return (doc ?? '').replace(/\D+/g, '');
}

/** SHA-256("KIRYAT_HOLDER_V1" || dígitos) — igual ao contrato (seção 7). */
export function holderDocumentHash(docDigits: string): Buffer {
  return createHash('sha256')
    .update(Buffer.concat([Buffer.from('KIRYAT_HOLDER_V1'), Buffer.from(docDigits)]))
    .digest();
}

export interface OwnershipInfo {
  /** Documento do titular (CNPJ) exatamente como o provedor devolveu. */
  holderDocument: string;
  /** true se o provedor confirmou que a conta é PJ do titular. */
  ok: boolean;
}

export interface EligibleBalance {
  /** Saldo elegível (D+0, dólar), em micro-USD (6 casas). */
  availableMicro: bigint;
  /** Mínimo observado na janela, em micro-USD. 0 se não houver histórico suficiente. */
  minInWindowMicro: bigint;
  /** Tamanho real da janela observada, em segundos. */
  windowSecs: number;
  /** Momento da leitura (unix, s). */
  asOf: number;
  /** Câmbio em micro (só no modo BRL_CONVERTIDO); 0 caso USD nativo. */
  fxRateMicro: bigint;
  /** Hash da resposta bruta do provedor (trilha de auditoria). */
  rawResponseHash: Buffer;
  /** true = dado completo e confiável; false = relatório inválido (não assinar). */
  valid: boolean;
  /** Motivo quando invalid (para o painel). */
  reason?: string;
}

export interface BankProvider {
  readonly name: string;
  readonly providerId: number;
  /** Confere o titular da conta (documento). */
  verifyOwnership(itemId: string): Promise<OwnershipInfo>;
  /** Saldo elegível + mínimo na janela. */
  getEligibleBalance(itemId: string, windowSecs: number): Promise<EligibleBalance>;
}

export interface MockState {
  /** Documento do titular que o mock devolve (default: o CNPJ fixado). */
  holderDocument: string;
  /** Saldo atual em micro-USD. */
  availableMicro: bigint;
  /** Mínimo observado na janela em micro-USD (default: igual ao atual). */
  minInWindowMicro: bigint;
  windowSecs: number;
  fxRateMicro: bigint;
  /** Força relatório inválido (simula item desconectado/consentimento expirado). */
  invalid: boolean;
  reason?: string;
}

/**
 * Provider simulado. O painel pode ajustar o saldo ("depositar"/"sacar") para
 * você ver a reserva reconhecida e o SUB_LASTREADO mudarem ao vivo.
 */
export class MockProvider implements BankProvider {
  readonly name = 'mock';
  readonly providerId = 1;
  private readonly byItem = new Map<string, MockState>();

  /** Documento padrão = CNPJ da Útil Atividade Web (titular fixo). */
  static readonly DEFAULT_HOLDER = '47509953000143';

  ensure(itemId: string): MockState {
    let s = this.byItem.get(itemId);
    if (!s) {
      s = {
        holderDocument: MockProvider.DEFAULT_HOLDER,
        availableMicro: 0n,
        minInWindowMicro: 0n,
        windowSecs: 86_400,
        fxRateMicro: 0n,
        invalid: false,
      };
      this.byItem.set(itemId, s);
    }
    return s;
  }

  /** Ajusta o estado simulado (usado pelos endpoints do painel). */
  set(itemId: string, patch: Partial<MockState>): MockState {
    const s = this.ensure(itemId);
    Object.assign(s, patch);
    // Se o mínimo não foi informado, acompanha o disponível (conservador: nunca acima).
    if (patch.availableMicro !== undefined && patch.minInWindowMicro === undefined) {
      s.minInWindowMicro = s.availableMicro < s.minInWindowMicro ? s.availableMicro : s.minInWindowMicro || s.availableMicro;
    }
    return s;
  }

  async verifyOwnership(itemId: string): Promise<OwnershipInfo> {
    const s = this.ensure(itemId);
    return { holderDocument: s.holderDocument, ok: !s.invalid && onlyDigits(s.holderDocument).length === 14 };
  }

  async getEligibleBalance(itemId: string, windowSecs: number): Promise<EligibleBalance> {
    const s = this.ensure(itemId);
    const now = Math.floor(Date.now() / 1000);
    if (s.invalid) {
      return {
        availableMicro: 0n, minInWindowMicro: 0n, windowSecs: s.windowSecs, asOf: now,
        fxRateMicro: s.fxRateMicro, rawResponseHash: Buffer.alloc(32), valid: false,
        reason: s.reason ?? 'item desconectado/consentimento expirado (simulado)',
      };
    }
    // O mínimo considerado nunca passa do disponível (proteção contra maquiagem de saldo).
    const minMicro = s.minInWindowMicro > 0n && s.minInWindowMicro <= s.availableMicro ? s.minInWindowMicro : s.availableMicro;
    const raw = JSON.stringify({ itemId, available: s.availableMicro.toString(), min: minMicro.toString(), asOf: now });
    return {
      availableMicro: s.availableMicro,
      minInWindowMicro: minMicro,
      windowSecs: Math.max(windowSecs, s.windowSecs),
      asOf: now,
      fxRateMicro: s.fxRateMicro,
      rawResponseHash: createHash('sha256').update(raw).digest(),
      valid: true,
    };
  }
}

/**
 * Esqueleto do PluggyProvider. Integração real exige: credencial do cofre KMS,
 * autenticação (chave de API de curta duração), checagem do status do item e
 * leitura só de saldo elegível em USD. Mantido como stub explícito — NÃO inventa
 * dado: enquanto não houver credencial/sandbox, lança erro claro.
 */
export class PluggyProvider implements BankProvider {
  readonly name = 'pluggy';
  readonly providerId = 2;
  constructor(private readonly _cfg: { baseUrl: string; getCredential: () => Promise<{ clientId: string; clientSecret: string }> }) {}
  async verifyOwnership(): Promise<OwnershipInfo> {
    throw new Error('PluggyProvider ainda não integrado: use o MockProvider em desenvolvimento (seção 4 do prompt).');
  }
  async getEligibleBalance(): Promise<EligibleBalance> {
    throw new Error('PluggyProvider ainda não integrado: use o MockProvider em desenvolvimento (seção 4 do prompt).');
  }
}
