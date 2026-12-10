import { desc, eq } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import { kuspPricePublications, type KuspPricePublication } from '../../db/kusp-schema.js';
import { badRequest, notFound } from '../../shared/errors.js';
import { toUnits } from '../../shared/money.js';
import type { KuspAuditService } from './audit.service.js';
import type { KuspMonitoringService } from './monitoring.service.js';
import type { KuspRegistryService } from './registry.service.js';
import { KuspSigner, canonicalJson } from './kusp-signer.js';
import { must } from './kusp-util.js';

/**
 * KUSP Universal Price Oracle — publicação do PREÇO DE REFERÊNCIA de cada ativo.
 *
 * Preço de referência ≠ preço de mercado: este módulo publica o valor definido
 * pela política contratual do ativo (ex.: US$ 1,00), assinado digitalmente quando
 * há chave configurada. O preço efetivamente negociado em mercado continua vindo
 * do feed existente (live-price-feed) e é exposto SEPARADAMENTE.
 *
 * Importante: publicar aqui NÃO força carteiras de terceiros a exibir o valor —
 * a API e os metadados ficam disponíveis para os provedores que optarem por integrar.
 */
export class KuspOracleService {
  constructor(
    private readonly db: Database,
    private readonly registry: KuspRegistryService,
    private readonly audit: KuspAuditService,
    private readonly monitoring: KuspMonitoringService,
    private readonly signer: KuspSigner | null,
    private readonly maxAgeMinutes: number,
  ) {}

  get signerPubkey(): string | null {
    return this.signer?.publicKeyBase58 ?? null;
  }

  async publish(actor: string, input: { assetIdOrCode: string; price: string; currency?: string; source?: string; validMinutes?: number }): Promise<KuspPricePublication> {
    const asset = await this.registry.getAsset(input.assetIdOrCode);
    const price = input.price.trim();
    if (toUnits(price, 8) <= 0n) throw badRequest('INVALID_PRICE', 'O preço de referência deve ser positivo.');
    const currency = (input.currency ?? asset.referenceCurrency).toUpperCase();
    const publishedAt = new Date();
    const validUntil = new Date(publishedAt.getTime() + (input.validMinutes ?? this.maxAgeMinutes) * 60_000);

    const payload = canonicalJson({
      assetCode: asset.assetCode,
      price,
      currency,
      publishedAt: publishedAt.toISOString(),
      validUntil: validUntil.toISOString(),
      source: input.source ?? 'policy',
    });
    const signed = this.signer ? this.signer.sign(payload) : null;

    const [inserted] = await this.db
      .insert(kuspPricePublications)
      .values({
        assetId: asset.id,
        price,
        currency,
        source: input.source ?? 'policy',
        publishedAt,
        validUntil,
        payloadHash: signed?.payloadHash ?? KuspSigner.hash(payload),
        signature: signed?.signature ?? null,
        signerPubkey: signed?.signerPubkey ?? null,
        publishedBy: actor,
      })
      .returning();
    const row = must(inserted);

    // A condição "preço desatualizado" deixou de valer para este ativo.
    await this.monitoring.resolveByKind('oracle.price_stale', asset.id);
    await this.audit.log({ actor, action: 'oracle.publish', entity: 'kusp_price_publications', entityId: row.id, after: { asset: asset.assetCode, price, currency, signed: Boolean(signed) } });
    return row;
  }

  /** Última publicação; marca STALE (e abre alerta) quando vencida — nunca entrega dado velho como válido. */
  async latest(assetIdOrCode: string): Promise<{ publication: KuspPricePublication | null; stale: boolean; signed: boolean }> {
    const asset = await this.registry.getAsset(assetIdOrCode);
    const [row] = await this.db
      .select()
      .from(kuspPricePublications)
      .where(eq(kuspPricePublications.assetId, asset.id))
      .orderBy(desc(kuspPricePublications.publishedAt))
      .limit(1);
    if (!row) return { publication: null, stale: true, signed: false };

    const expired = row.validUntil !== null && row.validUntil.getTime() < Date.now();
    if (expired && row.status === 'VALID') {
      await this.db.update(kuspPricePublications).set({ status: 'STALE' }).where(eq(kuspPricePublications.id, row.id));
      row.status = 'STALE';
      await this.monitoring.raise({
        severity: 'WARNING',
        kind: 'oracle.price_stale',
        assetId: asset.id,
        message: `Preço de referência de ${asset.assetCode} está desatualizado (publicado em ${row.publishedAt.toISOString()}).`,
      });
    }
    return { publication: row, stale: row.status !== 'VALID', signed: Boolean(row.signature) };
  }

  async revoke(actor: string, publicationId: string, reason: string): Promise<KuspPricePublication> {
    const [row] = await this.db.update(kuspPricePublications).set({ status: 'REVOKED' }).where(eq(kuspPricePublications.id, publicationId)).returning();
    if (!row) throw notFound('PUBLICATION_NOT_FOUND', 'Publicação não encontrada.');
    await this.audit.log({ actor, action: 'oracle.revoke', entity: 'kusp_price_publications', entityId: publicationId, after: { reason } });
    return row;
  }

  async history(assetIdOrCode: string, limit = 50): Promise<KuspPricePublication[]> {
    const asset = await this.registry.getAsset(assetIdOrCode);
    return this.db
      .select()
      .from(kuspPricePublications)
      .where(eq(kuspPricePublications.assetId, asset.id))
      .orderBy(desc(kuspPricePublications.publishedAt))
      .limit(Math.min(limit, 500));
  }

  /** Varre todos os ativos ATIVOS e abre alerta para preços vencidos (rotina de monitoramento). */
  async sweepStale(): Promise<number> {
    const assets = await this.registry.listAssets({ status: 'ACTIVE' });
    let stale = 0;
    for (const asset of assets) {
      const { publication, stale: isStale } = await this.latest(asset.id);
      if (!publication || isStale) stale += 1;
      if (!publication) {
        await this.monitoring.raise({
          severity: 'WARNING',
          kind: 'oracle.price_missing',
          assetId: asset.id,
          message: `Ativo ${asset.assetCode} está ACTIVE sem nenhuma publicação de preço de referência.`,
        });
      }
    }
    return stale;
  }

  /** Verificação independente de uma publicação (para integradores/auditoria). */
  static verifyPublication(p: Pick<KuspPricePublication, 'payloadHash' | 'signature' | 'signerPubkey'>): boolean {
    if (!p.payloadHash || !p.signature || !p.signerPubkey) return false;
    return KuspSigner.verify(p.payloadHash, p.signature, p.signerPubkey);
  }
}
