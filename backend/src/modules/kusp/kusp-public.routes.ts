import { Router } from 'express';
import { asyncHandler, ok } from '../../shared/http.js';
import type { KuspServices } from './kusp-admin.routes.js';

/**
 * API PÚBLICA do KUSP (/api/kusp/public) — transparência para carteiras,
 * exchanges, exploradores e integradores. Somente leitura, sem autenticação
 * (rate limit global se aplica).
 *
 * Avisos de honestidade embutidos nas respostas:
 * - `referencePrice` é o preço de referência publicado pela Kiryat — NÃO é
 *   cotação de mercado e NÃO obriga carteiras de terceiros a exibi-lo;
 * - `verificationLevel` distingue dado declarado / atestado / auditado;
 * - quando não há comprovação suficiente, os campos vêm nulos com a situação
 *   explícita em `notice` — nunca se apresenta cobertura sem dados.
 */
export function kuspPublicRoutes(s: KuspServices): Router {
  const r = Router();

  // Índice de ativos ativos (identidade global + redes oficiais).
  r.get('/assets', asyncHandler(async (_req, res) => {
    const assets = await s.registry.listAssets({ status: 'ACTIVE' });
    const out = [];
    for (const a of assets) {
      const deployments = await s.registry.listDeployments(a.id);
      out.push({
        assetCode: a.assetCode,
        name: a.name,
        symbol: a.symbol,
        decimals: a.decimals,
        description: a.description,
        iconUrl: a.iconUrl,
        referencePrice: a.referencePrice,
        referenceCurrency: a.referenceCurrency,
        redeemable: a.redeemable,
        networks: deployments
          .filter((d) => d.status === 'ACTIVE')
          .map((d) => ({ chain: d.chain.key, chainName: d.chain.name, contractAddress: d.contractAddress, tokenStandard: d.tokenStandard, decimals: d.decimals, isCanonical: d.isCanonical, explorerUrl: d.chain.explorerUrl })),
      });
    }
    return ok(res, out, { notice: 'Preço de referência publicado pela Kiryat Bit — não é cotação de mercado.' });
  }));

  // Ficha completa de um ativo.
  r.get('/assets/:code', asyncHandler(async (req, res) => {
    const { asset, issuer, deployments, latestSupply } = await s.registry.assetOverview((req.params.code ?? ""));
    const price = await s.oracle.latest(asset.id);
    const por = await s.por.latestPublished(asset.id);
    return ok(res, {
      assetCode: asset.assetCode,
      name: asset.name,
      symbol: asset.symbol,
      decimals: asset.decimals,
      status: asset.status,
      description: asset.description,
      iconUrl: asset.iconUrl,
      issuer: issuer ? { name: issuer.name, country: issuer.country } : null,
      redemptionPolicy: asset.redemptionPolicy,
      metadata: asset.metadata,
      networks: deployments.map((d) => ({
        chain: d.chain.key,
        chainName: d.chain.name,
        contractAddress: d.contractAddress,
        tokenStandard: d.tokenStandard,
        decimals: d.decimals,
        isCanonical: d.isCanonical,
        status: d.status,
        explorerUrl: d.chain.explorerUrl,
      })),
      referencePrice: {
        value: price.publication?.price ?? asset.referencePrice,
        currency: price.publication?.currency ?? asset.referenceCurrency,
        publishedAt: price.publication?.publishedAt ?? null,
        stale: price.stale,
        signed: price.signed,
        signerPubkey: price.publication?.signerPubkey ?? null,
        notice: 'Preço de referência da política do ativo — não é cotação de mercado.',
      },
      supply: latestSupply
        ? {
            total: latestSupply.totalSupply,
            circulating: latestSupply.circulatingSupply,
            treasuryInventory: latestSupply.treasuryInventory,
            capturedAt: latestSupply.capturedAt,
            source: latestSupply.source,
            verified: latestSupply.source === 'onchain',
          }
        : null,
      proofOfReserves: por
        ? {
            reportedAt: por.reportedAt,
            coverageBps: por.coverageBps,
            verificationLevel: por.verificationLevel,
            attestor: por.attestor,
            auditor: por.auditor,
          }
        : { notice: 'Nenhum relatório de reservas publicado para este ativo.' },
    });
  }));

  // Preço de referência (endpoint dedicado p/ integradores, com assinatura).
  r.get('/assets/:code/price', asyncHandler(async (req, res) => {
    const asset = await s.registry.getAsset((req.params.code ?? ""));
    const { publication, stale, signed } = await s.oracle.latest(asset.id);
    return ok(res, {
      assetCode: asset.assetCode,
      price: publication?.price ?? asset.referencePrice,
      currency: publication?.currency ?? asset.referenceCurrency,
      publishedAt: publication?.publishedAt ?? null,
      validUntil: publication?.validUntil ?? null,
      status: publication ? (stale ? 'STALE' : 'VALID') : 'NO_PUBLICATION',
      payloadHash: publication?.payloadHash ?? null,
      signature: publication?.signature ?? null,
      signerPubkey: publication?.signerPubkey ?? null,
      signed,
      notice: 'Preço de referência publicado pela Kiryat — não representa cotação de mercado nem obriga exibição por carteiras de terceiros.',
    });
  }));

  // Supply (separação total/circulante/cofre, com origem do dado).
  r.get('/assets/:code/supply', asyncHandler(async (req, res) => {
    const { asset, latestSupply } = await s.registry.assetOverview((req.params.code ?? ""));
    if (!latestSupply) return ok(res, { assetCode: asset.assetCode, supply: null, notice: 'Supply ainda não sincronizado.' });
    return ok(res, {
      assetCode: asset.assetCode,
      totalSupply: latestSupply.totalSupply,
      circulatingSupply: latestSupply.circulatingSupply,
      treasuryInventory: latestSupply.treasuryInventory,
      lockedSupply: latestSupply.lockedSupply,
      capturedAt: latestSupply.capturedAt,
      source: latestSupply.source,
      verified: latestSupply.source === 'onchain',
    });
  }));

  // Reservas/cobertura públicas = último relatório de PoR PUBLICADO.
  r.get('/assets/:code/reserves', asyncHandler(async (req, res) => {
    const asset = await s.registry.getAsset((req.params.code ?? ""));
    const por = await s.por.latestPublished(asset.id);
    if (!por) {
      return ok(res, {
        assetCode: asset.assetCode,
        reserves: null,
        notice: 'Nenhum relatório de reservas foi publicado. A ausência de relatório não significa cobertura — significa que não há comprovação publicada.',
      });
    }
    return ok(res, {
      assetCode: asset.assetCode,
      reportedAt: por.reportedAt,
      currency: por.currency,
      circulatingSupply: por.circulatingSupply,
      redemptionObligationsBase: por.redemptionObligationsBase,
      eligibleReservesBase: por.eligibleReservesBase,
      immediateLiquidityBase: por.immediateLiquidityBase,
      investmentsBase: por.investmentsBase,
      inTransitBase: por.inTransitBase,
      coverageBps: por.coverageBps,
      verificationLevel: por.verificationLevel,
      attestor: por.attestor,
      auditor: por.auditor,
      documents: por.documents,
      payloadHash: por.payloadHash,
      signature: por.signature,
      signerPubkey: por.signerPubkey,
      notice:
        por.verificationLevel === 'AUDITED'
          ? 'Relatório com auditoria independente.'
          : por.verificationLevel === 'ATTESTED'
            ? 'Relatório atestado pelo responsável indicado — não é auditoria independente.'
            : 'Dados DECLARADOS pela Kiryat Bit, sem atestação ou auditoria independente.',
    });
  }));

  // Histórico de relatórios publicados.
  r.get('/assets/:code/por-history', asyncHandler(async (req, res) => {
    const reports = await s.por.list((req.params.code ?? ""), true);
    return ok(res, reports.map((p) => ({
      id: p.id,
      reportedAt: p.reportedAt,
      coverageBps: p.coverageBps,
      verificationLevel: p.verificationLevel,
      currency: p.currency,
      eligibleReservesBase: p.eligibleReservesBase,
      redemptionObligationsBase: p.redemptionObligationsBase,
    })));
  }));

  // Histórico de preços de referência publicados.
  r.get('/assets/:code/price-history', asyncHandler(async (req, res) => {
    const history = await s.oracle.history((req.params.code ?? ""), 100);
    return ok(res, history.map((p) => ({ price: p.price, currency: p.currency, publishedAt: p.publishedAt, status: p.status, source: p.source })));
  }));

  // Status da infraestrutura pública (chave do assinador p/ verificação independente).
  r.get('/status', asyncHandler(async (_req, res) => {
    const assets = await s.registry.listAssets({ status: 'ACTIVE' });
    return ok(res, {
      protocol: 'KUSP — Kiryat Universal Stablecoin Protocol',
      version: '1.0.0',
      activeAssets: assets.length,
      oracleSignerPubkey: s.oracle.signerPubkey,
      signatureScheme: s.oracle.signerPubkey ? 'ed25519(sha256(canonical_json))' : null,
      docs: '/api/kusp/public/openapi.json',
    });
  }));

  return r;
}
