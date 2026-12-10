import { and, desc, eq, sql } from 'drizzle-orm';
import type { Database } from '../../db/client.js';
import {
  kuspAssetDeployments,
  kuspAssetRevisions,
  kuspAssets,
  kuspChains,
  kuspIssuers,
  kuspRpcEndpoints,
  kuspSupplySnapshots,
  type KuspAsset,
  type KuspAssetDeployment,
  type KuspChain,
  type KuspIssuer,
} from '../../db/kusp-schema.js';
import { badRequest, conflict, notFound } from '../../shared/errors.js';
import type { KuspAuditService } from './audit.service.js';
import { must } from './kusp-util.js';

/**
 * KUSP Token Registry — identidade global das stablecoins.
 *
 * Um ativo (kusp_assets) é a identidade GLOBAL; cada rede onde ele existe tem um
 * deployment próprio (kusp_asset_deployments) com endereço de contrato próprio.
 * Nunca se presume que o mesmo endereço vale em outra rede.
 */
export class KuspRegistryService {
  constructor(
    private readonly db: Database,
    private readonly audit: KuspAuditService,
  ) {}

  // ---------------------------------------------------------------- Emissores
  async createIssuer(actor: string, input: { name: string; document: string; documentType?: string; country?: string; contactEmail?: string }): Promise<KuspIssuer> {
    const document = input.document.replace(/\D/g, '') || input.document.trim();
    const [existing] = await this.db.select({ id: kuspIssuers.id }).from(kuspIssuers).where(eq(kuspIssuers.document, document)).limit(1);
    if (existing) throw conflict('ISSUER_EXISTS', 'Já existe um emissor com este documento.');
    const [inserted] = await this.db
      .insert(kuspIssuers)
      .values({ name: input.name, document, documentType: input.documentType ?? 'cnpj', country: input.country ?? 'BR', contactEmail: input.contactEmail })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor, action: 'issuer.create', entity: 'kusp_issuers', entityId: row.id, after: { name: input.name, document } });
    return row;
  }

  async updateIssuerStatus(actor: string, id: string, status: 'PENDING_KYB' | 'ACTIVE' | 'SUSPENDED', kyb?: Record<string, unknown>): Promise<KuspIssuer> {
    const before = await this.getIssuer(id);
    const [updated] = await this.db
      .update(kuspIssuers)
      .set({ status, ...(kyb ? { kyb } : {}), updatedAt: new Date() })
      .where(eq(kuspIssuers.id, id))
      .returning();
    const row = must(updated);
    await this.audit.log({ actor, action: 'issuer.status', entity: 'kusp_issuers', entityId: id, before: { status: before.status }, after: { status } });
    return row;
  }

  async getIssuer(id: string): Promise<KuspIssuer> {
    const [row] = await this.db.select().from(kuspIssuers).where(eq(kuspIssuers.id, id)).limit(1);
    if (!row) throw notFound('ISSUER_NOT_FOUND', 'Emissor não encontrado.');
    return row;
  }

  async listIssuers(): Promise<KuspIssuer[]> {
    return this.db.select().from(kuspIssuers).orderBy(kuspIssuers.name);
  }

  // ---------------------------------------------------------------- Ativos
  async createAsset(
    actor: string,
    input: {
      assetCode: string;
      name: string;
      symbol: string;
      decimals?: number;
      description?: string;
      iconUrl?: string;
      issuerId?: string;
      referencePrice?: string;
      referenceCurrency?: string;
      redeemable?: boolean;
      maxSupply?: string | null;
      issuancePolicy?: Record<string, unknown>;
      redemptionPolicy?: Record<string, unknown>;
      metadata?: Record<string, unknown>;
      legacyTokenSymbol?: string;
    },
  ): Promise<KuspAsset> {
    const assetCode = input.assetCode.trim().toUpperCase();
    const [existing] = await this.db.select({ id: kuspAssets.id }).from(kuspAssets).where(eq(kuspAssets.assetCode, assetCode)).limit(1);
    if (existing) throw conflict('ASSET_CODE_EXISTS', `Já existe um ativo com o código ${assetCode}.`);
    if (input.issuerId) await this.getIssuer(input.issuerId);
    const [inserted] = await this.db
      .insert(kuspAssets)
      .values({
        assetCode,
        name: input.name.trim(),
        symbol: input.symbol.trim().toUpperCase(),
        decimals: input.decimals ?? 6,
        description: input.description,
        iconUrl: input.iconUrl,
        issuerId: input.issuerId,
        referencePrice: input.referencePrice ?? '1',
        referenceCurrency: (input.referenceCurrency ?? 'USD').toUpperCase(),
        redeemable: input.redeemable ?? true,
        maxSupply: input.maxSupply ?? null,
        issuancePolicy: input.issuancePolicy ?? {},
        redemptionPolicy: input.redemptionPolicy ?? {},
        metadata: input.metadata ?? {},
        legacyTokenSymbol: input.legacyTokenSymbol,
      })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor, action: 'asset.create', entity: 'kusp_assets', entityId: row.id, after: { assetCode, symbol: row.symbol } });
    return row;
  }

  /** Campos estruturais são imutáveis; alterações permitidas geram revisão versionada. */
  async updateAsset(
    actor: string,
    id: string,
    patch: Partial<{
      name: string;
      description: string;
      iconUrl: string;
      status: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'RETIRED';
      referencePrice: string;
      redeemable: boolean;
      issuancePolicy: Record<string, unknown>;
      redemptionPolicy: Record<string, unknown>;
      metadata: Record<string, unknown>;
      legacyTokenSymbol: string;
    }>,
  ): Promise<KuspAsset> {
    const before = await this.getAsset(id);
    const changes: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined && JSON.stringify((before as Record<string, unknown>)[k]) !== JSON.stringify(v)) changes[k] = v;
    }
    if (Object.keys(changes).length === 0) return before;

    const [updated] = await this.db
      .update(kuspAssets)
      .set({ ...(changes as Record<string, never>), updatedAt: new Date() })
      .where(eq(kuspAssets.id, id))
      .returning();
    const row = must(updated);

    const [agg] = await this.db
      .select({ maxVersion: sql<number>`coalesce(max(${kuspAssetRevisions.version}), 0)::int` })
      .from(kuspAssetRevisions)
      .where(eq(kuspAssetRevisions.assetId, id));
    await this.db.insert(kuspAssetRevisions).values({ assetId: id, version: (agg?.maxVersion ?? 0) + 1, changedBy: actor, changes });
    await this.audit.log({ actor, action: 'asset.update', entity: 'kusp_assets', entityId: id, before: pick(before, Object.keys(changes)), after: changes });
    return row;
  }

  async getAsset(idOrCode: string): Promise<KuspAsset> {
    const byId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrCode);
    const [row] = await this.db
      .select()
      .from(kuspAssets)
      .where(byId ? eq(kuspAssets.id, idOrCode) : eq(kuspAssets.assetCode, idOrCode.toUpperCase()))
      .limit(1);
    if (!row) throw notFound('ASSET_NOT_FOUND', 'Ativo não encontrado no registro KUSP.');
    return row;
  }

  async listAssets(filter: { status?: 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'RETIRED' } = {}): Promise<KuspAsset[]> {
    return this.db
      .select()
      .from(kuspAssets)
      .where(filter.status ? eq(kuspAssets.status, filter.status) : undefined)
      .orderBy(kuspAssets.assetCode);
  }

  async listRevisions(assetId: string) {
    return this.db.select().from(kuspAssetRevisions).where(eq(kuspAssetRevisions.assetId, assetId)).orderBy(desc(kuspAssetRevisions.version));
  }

  // ---------------------------------------------------------------- Deployments (contratos por rede)
  async addDeployment(
    actor: string,
    input: {
      assetId: string;
      chainId: string;
      contractAddress: string;
      tokenStandard?: string;
      decimals: number;
      isCanonical?: boolean;
      treasuryAddress?: string;
      deployedAt?: string;
    },
  ): Promise<KuspAssetDeployment> {
    await this.getAsset(input.assetId);
    const [chain] = await this.db.select().from(kuspChains).where(eq(kuspChains.id, input.chainId)).limit(1);
    if (!chain) throw notFound('CHAIN_NOT_FOUND', 'Rede não cadastrada.');
    const [dup] = await this.db
      .select({ id: kuspAssetDeployments.id })
      .from(kuspAssetDeployments)
      .where(and(eq(kuspAssetDeployments.assetId, input.assetId), eq(kuspAssetDeployments.chainId, input.chainId)))
      .limit(1);
    if (dup) throw conflict('DEPLOYMENT_EXISTS', 'Este ativo já tem contrato registrado nesta rede.');
    if (input.isCanonical) {
      const [canonical] = await this.db
        .select({ id: kuspAssetDeployments.id })
        .from(kuspAssetDeployments)
        .where(and(eq(kuspAssetDeployments.assetId, input.assetId), eq(kuspAssetDeployments.isCanonical, true)))
        .limit(1);
      if (canonical) throw conflict('CANONICAL_EXISTS', 'O ativo já tem uma rede canônica. Remova a atual antes.');
    }
    const [inserted] = await this.db
      .insert(kuspAssetDeployments)
      .values({
        assetId: input.assetId,
        chainId: input.chainId,
        contractAddress: input.contractAddress.trim(),
        tokenStandard: input.tokenStandard ?? 'token-2022',
        decimals: input.decimals,
        isCanonical: input.isCanonical ?? false,
        treasuryAddress: input.treasuryAddress,
        deployedAt: input.deployedAt ? new Date(input.deployedAt) : undefined,
      })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor, action: 'deployment.add', entity: 'kusp_asset_deployments', entityId: row.id, after: { chain: chain.key, contract: row.contractAddress } });
    return row;
  }

  async setDeploymentStatus(actor: string, id: string, status: 'PLANNED' | 'ACTIVE' | 'PAUSED' | 'RETIRED'): Promise<KuspAssetDeployment> {
    const [row] = await this.db.update(kuspAssetDeployments).set({ status }).where(eq(kuspAssetDeployments.id, id)).returning();
    if (!row) throw notFound('DEPLOYMENT_NOT_FOUND', 'Deployment não encontrado.');
    await this.audit.log({ actor, action: 'deployment.status', entity: 'kusp_asset_deployments', entityId: id, after: { status } });
    return row;
  }

  async listDeployments(assetId: string): Promise<Array<KuspAssetDeployment & { chain: KuspChain }>> {
    const rows = await this.db
      .select({ deployment: kuspAssetDeployments, chain: kuspChains })
      .from(kuspAssetDeployments)
      .innerJoin(kuspChains, eq(kuspChains.id, kuspAssetDeployments.chainId))
      .where(eq(kuspAssetDeployments.assetId, assetId));
    return rows.map((r) => ({ ...r.deployment, chain: r.chain }));
  }

  // ---------------------------------------------------------------- Visão consolidada (registro público)
  /** Visão completa do ativo: identidade + contratos por rede + último supply conhecido. */
  async assetOverview(idOrCode: string) {
    const asset = await this.getAsset(idOrCode);
    const deployments = await this.listDeployments(asset.id);
    const [supply] = await this.db
      .select()
      .from(kuspSupplySnapshots)
      .where(and(eq(kuspSupplySnapshots.assetId, asset.id), sql`${kuspSupplySnapshots.deploymentId} is null`))
      .orderBy(desc(kuspSupplySnapshots.capturedAt))
      .limit(1);
    const issuer = asset.issuerId ? await this.getIssuer(asset.issuerId).catch(() => null) : null;
    return { asset, issuer, deployments, latestSupply: supply ?? null };
  }

  // ---------------------------------------------------------------- Redes e RPCs (cadastro)
  async createChain(actor: string, input: { key: string; name: string; family: 'solana' | 'evm' | 'other'; chainRef?: string; explorerUrl?: string }): Promise<KuspChain> {
    const key = input.key.trim().toLowerCase();
    if (!/^[a-z0-9-]{3,40}$/.test(key)) throw badRequest('INVALID_CHAIN_KEY', 'Chave de rede inválida (use letras minúsculas, números e hífen).');
    const [dup] = await this.db.select({ id: kuspChains.id }).from(kuspChains).where(eq(kuspChains.key, key)).limit(1);
    if (dup) throw conflict('CHAIN_EXISTS', 'Rede já cadastrada.');
    const [inserted] = await this.db
      .insert(kuspChains)
      .values({ key, name: input.name, family: input.family, chainRef: input.chainRef, explorerUrl: input.explorerUrl })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor, action: 'chain.create', entity: 'kusp_chains', entityId: row.id, after: { key } });
    return row;
  }

  async listChains(): Promise<KuspChain[]> {
    return this.db.select().from(kuspChains).orderBy(kuspChains.key);
  }

  async addRpcEndpoint(actor: string, input: { chainId: string; url: string; priority?: number }) {
    const [chain] = await this.db.select().from(kuspChains).where(eq(kuspChains.id, input.chainId)).limit(1);
    if (!chain) throw notFound('CHAIN_NOT_FOUND', 'Rede não cadastrada.');
    const [inserted] = await this.db
      .insert(kuspRpcEndpoints)
      .values({ chainId: input.chainId, url: input.url.trim(), priority: input.priority ?? 100 })
      .returning();
    const row = must(inserted);
    await this.audit.log({ actor, action: 'rpc.add', entity: 'kusp_rpc_endpoints', entityId: row.id, after: { chain: chain.key, url: row.url } });
    return row;
  }

  async listRpcEndpoints(chainId?: string) {
    return this.db
      .select()
      .from(kuspRpcEndpoints)
      .where(chainId ? eq(kuspRpcEndpoints.chainId, chainId) : undefined)
      .orderBy(kuspRpcEndpoints.priority);
  }

  // ---------------------------------------------------------------- Auto-registro (Cunhagem → KUSP)
  /**
   * Auto-registro IDEMPOTENTE de um token criado na Cunhagem/cofre como ativo KUSP.
   * Cria o Asset (status DRAFT) por `assetCode` e o Deployment na rede Solana, se ainda
   * não existirem; é seguro chamar várias vezes (reusa o que já existe). Em colisão de
   * símbolo (mesmo code já cadastrado na rede com OUTRO mint), NÃO sobrescreve: devolve
   * `skipped: 'SYMBOL_COLLISION'` para o admin resolver manualmente no Registry.
   *
   * O ativo nasce DRAFT de propósito: ainda faltam oráculo de preço e reservas para ele
   * sair de "dados insuficientes" — o auto-registro só garante que ele APAREÇA no painel.
   */
  async ensureFactoryRegistration(
    actor: string,
    input: {
      assetCode: string;
      name: string;
      symbol: string;
      decimals: number;
      mint: string;
      treasuryAddress?: string;
      chainKey: string;
      referencePrice?: string;
      referenceCurrency?: string;
    },
  ): Promise<{ assetId: string; assetCode: string; deploymentId: string | null; createdAsset: boolean; createdDeployment: boolean; skipped?: 'SYMBOL_COLLISION' }> {
    const assetCode = input.assetCode.trim().toUpperCase();

    // 1) Asset: reusa por código ou cria novo (DRAFT).
    const [found] = await this.db.select().from(kuspAssets).where(eq(kuspAssets.assetCode, assetCode)).limit(1);
    const createdAsset = !found;
    const asset: KuspAsset = found ?? (await this.createAsset(actor, {
      assetCode,
      name: input.name,
      symbol: input.symbol || assetCode,
      decimals: input.decimals,
      referencePrice: input.referencePrice,
      referenceCurrency: input.referenceCurrency,
      metadata: { source: 'factory-autoregister', mint: input.mint.trim() },
    }));

    // 2) Rede: acha por key (semeia as padrões se faltar).
    let [chain] = await this.db.select().from(kuspChains).where(eq(kuspChains.key, input.chainKey)).limit(1);
    if (!chain) {
      await this.seedDefaultChains();
      [chain] = await this.db.select().from(kuspChains).where(eq(kuspChains.key, input.chainKey)).limit(1);
    }
    if (!chain) throw notFound('CHAIN_NOT_FOUND', `Rede ${input.chainKey} não cadastrada.`);

    // 3) Deployment: idempotente por asset+rede. Se já existe com OUTRO mint = colisão de símbolo.
    const [existingDep] = await this.db
      .select()
      .from(kuspAssetDeployments)
      .where(and(eq(kuspAssetDeployments.assetId, asset.id), eq(kuspAssetDeployments.chainId, chain.id)))
      .limit(1);
    if (existingDep) {
      const collision = existingDep.contractAddress.trim() !== input.mint.trim();
      return {
        assetId: asset.id,
        assetCode,
        deploymentId: existingDep.id,
        createdAsset,
        createdDeployment: false,
        ...(collision ? { skipped: 'SYMBOL_COLLISION' as const } : {}),
      };
    }

    const deployment = await this.addDeployment(actor, {
      assetId: asset.id,
      chainId: chain.id,
      contractAddress: input.mint,
      tokenStandard: 'spl',
      decimals: input.decimals,
      // Só marca canônica quando o ativo acabou de nascer (evita CANONICAL_EXISTS num ativo manual pré-existente).
      isCanonical: createdAsset,
      treasuryAddress: input.treasuryAddress,
    });
    return { assetId: asset.id, assetCode, deploymentId: deployment.id, createdAsset, createdDeployment: true };
  }

  /** Seed idempotente das redes padrão (Solana mainnet/devnet) — não duplica. */
  async seedDefaultChains(): Promise<void> {
    const defaults = [
      { key: 'solana-mainnet', name: 'Solana Mainnet', family: 'solana' as const, explorerUrl: 'https://explorer.solana.com' },
      { key: 'solana-devnet', name: 'Solana Devnet', family: 'solana' as const, explorerUrl: 'https://explorer.solana.com?cluster=devnet' },
    ];
    for (const c of defaults) {
      await this.db.insert(kuspChains).values(c).onConflictDoNothing();
    }
  }
}

function pick(obj: object, keys: string[]): Record<string, unknown> {
  const rec = obj as Record<string, unknown>;
  return Object.fromEntries(keys.map((k) => [k, rec[k]]));
}
