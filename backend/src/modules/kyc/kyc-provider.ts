import type { Logger } from '../../shared/logger.js';
import type { DocKind } from './cpf-cnpj.js';

/**
 * Abstração de verificação de identidade (KYC). Permite trocar o provedor real
 * (idwall/CAF/Serpro/etc.) por um verificador de sandbox em dev/teste — mesmo
 * padrão do e-mail (Nodemailer/Console) e do telefone (Twilio/Console).
 */
export interface KycInput {
  cpfCnpj: string; // apenas dígitos (já validado)
  docKind: DocKind;
  fullName: string;
  documentBase64: string; // bytes do documento em base64 (sem o prefixo data URL)
  documentMime: string;
}

export interface KycResult {
  status: 'approved' | 'pending' | 'rejected';
  providerRef?: string;
  reason?: string;
}

export interface KycProvider {
  readonly name: string;
  verify(input: KycInput): Promise<KycResult>;
}

/**
 * Processo MANUAL (padrão, sem provedor automático contratado): a submissão entra na
 * fila como 'pending' e um admin aprova/reprova depois (ver rotas /api/kyc/admin).
 * Nenhuma chamada externa; o documento é guardado para revisão pelo KycService.
 */
export class ManualKycProvider implements KycProvider {
  readonly name = 'manual';
  constructor(private readonly logger: Logger) {}

  async verify(input: KycInput): Promise<KycResult> {
    this.logger.info({ docKind: input.docKind, mime: input.documentMime }, 'KYC recebido para revisão manual (pending)');
    return { status: 'pending', providerRef: 'manual', reason: 'Documento recebido. Verificação em análise pela equipe.' };
  }
}

/**
 * Provedor real via HTTP (genérico): envia CPF/CNPJ + documento e lê o veredito.
 * Configurado por KYC_API_URL + KYC_API_KEY. O payload/parse pode ser adaptado ao
 * provedor contratado; mantém-se defensivo (qualquer falha vira 'pending' para revisão).
 */
export class HttpKycProvider implements KycProvider {
  readonly name = 'http';
  constructor(
    private readonly config: { apiUrl: string; apiKey: string },
    private readonly logger: Logger,
  ) {}

  async verify(input: KycInput): Promise<KycResult> {
    try {
      const res = await fetch(this.config.apiUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.config.apiKey}` },
        body: JSON.stringify({
          document: input.cpfCnpj,
          documentKind: input.docKind,
          fullName: input.fullName,
          image: input.documentBase64,
          imageMime: input.documentMime,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { status?: string; ref?: string; id?: string; reason?: string };
      const raw = String(json.status || '').toLowerCase();
      const status: KycResult['status'] = raw === 'approved' || raw === 'aprovado' ? 'approved' : raw === 'rejected' || raw === 'reprovado' ? 'rejected' : 'pending';
      return { status, providerRef: json.ref || json.id, reason: json.reason };
    } catch (err) {
      // Nunca aprova por falha de rede: deixa pendente para nova tentativa/revisão.
      this.logger.error({ err }, 'Falha ao consultar provedor de KYC; marcando pendente');
      return { status: 'pending', reason: 'Verificação temporariamente indisponível. Tente novamente.' };
    }
  }
}
