import { createHash } from 'node:crypto';
import { desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { kycDocuments, users, type User } from '../../db/schema.js';
import { badRequest, notFound } from '../../shared/errors.js';
import type { Logger } from '../../shared/logger.js';
import { maskCpfCnpj, validateCpfCnpj } from './cpf-cnpj.js';
import { qualifyDocument } from './document-qualifier.js';
import type { KycProvider } from './kyc-provider.js';

export type KycStatus = 'none' | 'pending' | 'approved' | 'rejected';
export type DocType = 'rg' | 'cnh';

export interface KycStatusDTO {
  status: KycStatus;
  cpfCnpj: string | null; // mascarado
  submittedAt: string | null;
  reason?: string;
}

export interface KycPendingDTO {
  userId: string;
  name: string;
  email: string;
  cpfCnpj: string | null; // mascarado
  docType: string | null; // 'rg' | 'cnh'
  submittedAt: string | null;
}

// Documento em base64 (~4,6 MB de imagem). A rota /api/kyc usa limite de corpo próprio.
const MAX_DOC_BASE64 = 6_200_000;

/** Extrai mime + base64 puro de um data URL (data:image/jpeg;base64,xxxx). */
function parseDataUrl(dataUrl: string): { mime: string; base64: string } | null {
  const m = /^data:([a-zA-Z0-9./+-]+);base64,(.+)$/s.exec(String(dataUrl || '').trim());
  if (!m) return null;
  return { mime: m[1]!.toLowerCase(), base64: m[2]! };
}

export class KycService {
  constructor(
    private readonly db: Database,
    private readonly provider: KycProvider,
    private readonly logger: Logger,
  ) {}

  statusOf(user: User): KycStatusDTO {
    return {
      status: (user.kycStatus as KycStatus) ?? 'none',
      cpfCnpj: user.cpfCnpj ? maskCpfCnpj(user.cpfCnpj) : null,
      submittedAt: user.kycSubmittedAt ? user.kycSubmittedAt.toISOString() : null,
    };
  }

  /**
   * Envia CPF/CNPJ + foto do documento. No processo manual (padrão) fica 'pending' e o
   * documento é guardado para revisão por um admin; com provedor automático, decide na hora.
   * Idempotente quando já aprovado.
   */
  async submit(user: User, input: { cpfCnpj: string; documentDataUrl: string; selfieDataUrl: string; docType: DocType; fullName?: string }): Promise<KycStatusDTO> {
    if ((user.kycStatus as KycStatus) === 'approved') return this.statusOf(user);

    const doc = validateCpfCnpj(input.cpfCnpj);
    if (!doc) throw badRequest('CPF_CNPJ_INVALID', 'CPF ou CNPJ inválido. Confira os números.', [{ field: 'cpfCnpj', message: 'CPF/CNPJ inválido.' }]);

    if (input.docType !== 'rg' && input.docType !== 'cnh') {
      throw badRequest('KYC_DOC_TYPE_INVALID', 'Selecione o tipo de documento: RG ou CNH.', [{ field: 'docType', message: 'Tipo inválido.' }]);
    }

    // ---- Documento (RG/CNH) ----
    const parsed = parseDataUrl(input.documentDataUrl);
    if (!parsed || !/^image\//.test(parsed.mime)) {
      throw badRequest('KYC_DOC_INVALID', 'Envie uma foto do documento (imagem).', [{ field: 'document', message: 'Foto do documento obrigatória.' }]);
    }
    if (parsed.base64.length > MAX_DOC_BASE64) {
      throw badRequest('KYC_DOC_TOO_LARGE', 'A foto do documento é muito grande. Envie uma imagem de até ~4 MB.', [{ field: 'document', message: 'Imagem muito grande.' }]);
    }
    const buffer = Buffer.from(parsed.base64, 'base64');
    qualifyDocument(parsed.mime, buffer); // assinatura real JPG/PNG + dimensões/tamanho plausíveis
    const docSha256 = createHash('sha256').update(parsed.base64).digest('hex');

    // ---- Selfie segurando o documento (prova de posse) ----
    const selfie = parseDataUrl(input.selfieDataUrl);
    if (!selfie || !/^image\//.test(selfie.mime)) {
      throw badRequest('KYC_SELFIE_INVALID', 'Envie a selfie segurando o documento.', [{ field: 'selfie', message: 'Selfie com o documento obrigatória.' }]);
    }
    if (selfie.base64.length > MAX_DOC_BASE64) {
      throw badRequest('KYC_SELFIE_TOO_LARGE', 'A selfie é muito grande. Envie uma imagem de até ~4 MB.', [{ field: 'selfie', message: 'Imagem muito grande.' }]);
    }
    const selfieBuf = Buffer.from(selfie.base64, 'base64');
    try {
      qualifyDocument(selfie.mime, selfieBuf);
    } catch {
      throw badRequest('KYC_SELFIE_LOW_QUALITY', 'A selfie precisa ser uma foto nítida (JPG/PNG) com o rosto e o documento visíveis.', [{ field: 'selfie', message: 'Selfie inválida.' }]);
    }
    const selfieSha256 = createHash('sha256').update(selfie.base64).digest('hex');
    const fullName = (input.fullName || user.name || '').trim();

    const result = await this.provider.verify({
      cpfCnpj: doc.digits,
      docKind: doc.kind,
      fullName,
      documentBase64: parsed.base64,
      documentMime: parsed.mime,
    });

    const decided = result.status === 'approved' || result.status === 'rejected';

    // Processo manual: guarda o documento para revisão enquanto estiver pendente.
    if (result.status === 'pending') {
      const docRow = {
        mime: parsed.mime, dataBase64: parsed.base64, sha256: docSha256,
        selfieMime: selfie.mime, selfieDataBase64: selfie.base64, selfieSha256,
      };
      await this.db
        .insert(kycDocuments)
        .values({ userId: user.id, ...docRow })
        .onConflictDoUpdate({ target: kycDocuments.userId, set: { ...docRow, createdAt: sql`now()` } });
    }

    await this.db
      .update(users)
      .set({
        cpfCnpj: doc.digits,
        kycStatus: result.status,
        kycSubmittedAt: sql`now()`,
        kycReviewedAt: decided ? sql`now()` : null,
        kycProviderRef: result.providerRef ?? null,
        kycDocSha256: docSha256,
        kycDocMime: parsed.mime,
        kycDocType: input.docType,
        updatedAt: sql`now()`,
      })
      .where(eq(users.id, user.id));

    this.logger.info({ userId: user.id, doc: maskCpfCnpj(doc.digits), status: result.status, provider: this.provider.name }, 'KYC enviado');
    return { status: result.status, cpfCnpj: maskCpfCnpj(doc.digits), submittedAt: new Date().toISOString(), reason: result.reason };
  }

  // ---------------------------------------------------------------- Admin (revisão manual)

  /** Lista as submissões aguardando revisão (status 'pending'). */
  async listPending(): Promise<KycPendingDTO[]> {
    const rows = await this.db
      .select({ id: users.id, name: users.name, email: users.email, cpfCnpj: users.cpfCnpj, docType: users.kycDocType, submittedAt: users.kycSubmittedAt })
      .from(users)
      .where(eq(users.kycStatus, 'pending'))
      .orderBy(desc(users.kycSubmittedAt));
    return rows.map((r) => ({
      userId: r.id,
      name: r.name,
      email: r.email,
      cpfCnpj: r.cpfCnpj ? maskCpfCnpj(r.cpfCnpj) : null,
      docType: r.docType ?? null,
      submittedAt: r.submittedAt ? r.submittedAt.toISOString() : null,
    }));
  }

  /** Imagem enviada por um usuário (documento ou selfie) para o admin visualizar. */
  async getDocument(userId: string, kind: 'document' | 'selfie' = 'document'): Promise<{ mime: string; buffer: Buffer }> {
    const [row] = await this.db.select().from(kycDocuments).where(eq(kycDocuments.userId, userId)).limit(1);
    if (!row) throw notFound('KYC_DOC_NOT_FOUND', 'Documento não encontrado (talvez já revisado).');
    if (kind === 'selfie') {
      if (!row.selfieDataBase64 || !row.selfieMime) throw notFound('KYC_SELFIE_NOT_FOUND', 'Selfie não encontrada.');
      return { mime: row.selfieMime, buffer: Buffer.from(row.selfieDataBase64, 'base64') };
    }
    return { mime: row.mime, buffer: Buffer.from(row.dataBase64, 'base64') };
  }

  /** Decisão do admin: aprova ou reprova e descarta o documento guardado. */
  async review(userId: string, decision: 'approve' | 'reject', reason?: string): Promise<KycStatusDTO> {
    const [user] = await this.db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) throw notFound('USER_NOT_FOUND', 'Usuário não encontrado.');
    const status: KycStatus = decision === 'approve' ? 'approved' : 'rejected';
    await this.db
      .update(users)
      .set({ kycStatus: status, kycReviewedAt: sql`now()`, kycProviderRef: `manual:${decision}`, updatedAt: sql`now()` })
      .where(eq(users.id, userId));
    // Documento não é mais necessário após a decisão (minimiza retenção de dado sensível).
    await this.db.delete(kycDocuments).where(eq(kycDocuments.userId, userId));
    this.logger.info({ userId, status, reason }, 'KYC revisado (manual)');
    return { status, cpfCnpj: user.cpfCnpj ? maskCpfCnpj(user.cpfCnpj) : null, submittedAt: user.kycSubmittedAt ? user.kycSubmittedAt.toISOString() : null, reason };
  }
}
