import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { badRequest } from '../../shared/errors.js';
import { asyncHandler, created, ok } from '../../shared/http.js';
import type { KuspAuditService } from './audit.service.js';
import type { KuspInvestmentsService } from './investments.service.js';
import type { KuspMonitoringService } from './monitoring.service.js';
import type { KuspMultichainService } from './multichain.service.js';
import type { KuspOracleService } from './oracle.service.js';
import type { KuspPorService } from './por.service.js';
import type { KuspRbac } from './rbac.js';
import { KUSP_ROLES } from './rbac.js';
import type { KuspRedemptionsService } from './redemptions.service.js';
import type { KuspRegistryService } from './registry.service.js';
import type { KuspReserveService } from './reserve.service.js';
import type { KuspTreasuryService } from './treasury.service.js';

/** Rotas administrativas do KUSP (/api/kusp). Todas exigem Bearer + papel. */

const uuid = z.string().uuid();
const bigintStr = z.string().regex(/^\d+$/, 'use unidades-base inteiras (string de dígitos)');
const decimalStr = z.string().regex(/^\d+(\.\d+)?$/, 'decimal inválido');

function parse<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const r = schema.safeParse(body);
  if (!r.success) throw badRequest('INVALID_INPUT', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

export interface KuspServices {
  rbac: KuspRbac;
  audit: KuspAuditService;
  registry: KuspRegistryService;
  oracle: KuspOracleService;
  treasury: KuspTreasuryService;
  investments: KuspInvestmentsService;
  reserve: KuspReserveService;
  redemptions: KuspRedemptionsService;
  multichain: KuspMultichainService;
  por: KuspPorService;
  monitoring: KuspMonitoringService;
}

export function kuspAdminRoutes(s: KuspServices, guards: { write: RequestHandler }): Router {
  const r = Router();
  const actor = (req: { kuspActor?: { user: { email: string } } }) => req.kuspActor!.user.email;

  // Leitura ampla (qualquer papel KUSP, incl. AUDITOR/ANALYST)
  const read = s.rbac.require(KUSP_ROLES, { allowReadAll: true });
  const financeWrite = s.rbac.require(['FINANCE_ADMIN']);
  const treasuryWrite = s.rbac.require(['FINANCE_ADMIN', 'TREASURY_MANAGER']);
  const reserveWrite = s.rbac.require(['FINANCE_ADMIN', 'RESERVE_MANAGER']);
  const investWrite = s.rbac.require(['FINANCE_ADMIN', 'INVESTMENT_MANAGER']);
  const redemptionWrite = s.rbac.require(['FINANCE_ADMIN', 'REDEMPTION_OPERATOR']);
  const superadmin = s.rbac.require([]); // só superadmin passa (lista vazia)

  // ---------------------------------------------------------------- Dashboard
  r.get('/dashboard', read, asyncHandler(async (_req, res) => {
    const assets = await s.registry.listAssets();
    const perAsset = [];
    for (const asset of assets) {
      const snap = await s.reserve.latestSnapshot(asset.id).catch(() => null);
      const price = await s.oracle.latest(asset.id).catch(() => null);
      perAsset.push({
        id: asset.id,
        assetCode: asset.assetCode,
        name: asset.name,
        symbol: asset.symbol,
        status: asset.status,
        referencePrice: asset.referencePrice,
        referenceCurrency: asset.referenceCurrency,
        coverage: snap
          ? {
              coverageBps: snap.coverageBps,
              dataComplete: snap.dataComplete,
              obligationsBase: snap.redemptionObligationsBase,
              eligibleBase: snap.eligibleReservesBase,
              immediateLiquidityBase: snap.immediateLiquidityBase,
              computedAt: snap.computedAt,
              currency: snap.currency,
            }
          : null,
        priceStale: price ? price.stale : true,
      });
    }
    const pendingRedemptions = await s.redemptions.list({ limit: 1 });
    const alerts = await s.monitoring.summary();
    const chains = await s.multichain.status();
    return ok(res, { assets: perAsset, alerts, totalRedemptions: pendingRedemptions.total, multichain: chains });
  }));

  // ---------------------------------------------------------------- RBAC
  r.get('/roles', read, asyncHandler(async (_req, res) => ok(res, { roles: KUSP_ROLES, grants: await s.rbac.listGrants() })));
  r.post('/roles/grant', superadmin, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ email: z.string().email(), role: z.enum(KUSP_ROLES as [string, ...string[]]) }), req.body);
    await s.rbac.grant(req.kuspActor!, body.email, body.role as never);
    return ok(res, { granted: body });
  }));
  r.post('/roles/revoke', superadmin, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ email: z.string().email(), role: z.enum(KUSP_ROLES as [string, ...string[]]) }), req.body);
    await s.rbac.revoke(req.kuspActor!, body.email, body.role as never);
    return ok(res, { revoked: body });
  }));

  // ---------------------------------------------------------------- Registry: emissores
  r.get('/issuers', read, asyncHandler(async (_req, res) => ok(res, await s.registry.listIssuers())));
  r.post('/issuers', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        name: z.string().min(2).max(160),
        document: z.string().min(8).max(32),
        documentType: z.string().max(16).optional(),
        country: z.string().length(2).optional(),
        contactEmail: z.string().email().optional(),
      }),
      req.body,
    );
    return created(res, await s.registry.createIssuer(actor(req), body));
  }));
  r.patch('/issuers/:id/status', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ status: z.enum(['PENDING_KYB', 'ACTIVE', 'SUSPENDED']), kyb: z.record(z.unknown()).optional() }), req.body);
    return ok(res, await s.registry.updateIssuerStatus(actor(req), parse(uuid, (req.params.id ?? "")), body.status, body.kyb));
  }));

  // ---------------------------------------------------------------- Registry: ativos
  r.get('/assets', read, asyncHandler(async (req, res) => {
    const status = req.query.status ? parse(z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'RETIRED']), req.query.status) : undefined;
    return ok(res, await s.registry.listAssets({ status }));
  }));
  r.post('/assets', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        assetCode: z.string().min(3).max(40),
        name: z.string().min(2).max(80),
        symbol: z.string().min(2).max(12),
        decimals: z.number().int().min(0).max(12).optional(),
        description: z.string().max(2000).optional(),
        iconUrl: z.string().url().optional(),
        issuerId: uuid.optional(),
        referencePrice: decimalStr.optional(),
        referenceCurrency: z.string().min(3).max(8).optional(),
        redeemable: z.boolean().optional(),
        maxSupply: bigintStr.nullable().optional(),
        issuancePolicy: z.record(z.unknown()).optional(),
        redemptionPolicy: z.record(z.unknown()).optional(),
        metadata: z.record(z.unknown()).optional(),
        legacyTokenSymbol: z.string().max(10).optional(),
      }),
      req.body,
    );
    return created(res, await s.registry.createAsset(actor(req), body));
  }));
  r.get('/assets/:idOrCode', read, asyncHandler(async (req, res) => ok(res, await s.registry.assetOverview((req.params.idOrCode ?? "")))));
  r.patch('/assets/:id', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        name: z.string().min(2).max(80).optional(),
        description: z.string().max(2000).optional(),
        iconUrl: z.string().url().optional(),
        status: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'RETIRED']).optional(),
        referencePrice: decimalStr.optional(),
        redeemable: z.boolean().optional(),
        issuancePolicy: z.record(z.unknown()).optional(),
        redemptionPolicy: z.record(z.unknown()).optional(),
        metadata: z.record(z.unknown()).optional(),
        legacyTokenSymbol: z.string().max(10).optional(),
      }),
      req.body,
    );
    return ok(res, await s.registry.updateAsset(actor(req), parse(uuid, (req.params.id ?? "")), body));
  }));
  r.get('/assets/:id/revisions', read, asyncHandler(async (req, res) => ok(res, await s.registry.listRevisions(parse(uuid, (req.params.id ?? ""))))));

  // ---------------------------------------------------------------- Registry: redes / RPCs / deployments
  r.get('/chains', read, asyncHandler(async (_req, res) => ok(res, await s.registry.listChains())));
  r.post('/chains', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({ key: z.string().min(3).max(40), name: z.string().min(2).max(60), family: z.enum(['solana', 'evm', 'other']), chainRef: z.string().max(100).optional(), explorerUrl: z.string().url().optional() }),
      req.body,
    );
    return created(res, await s.registry.createChain(actor(req), body));
  }));
  r.get('/rpc-endpoints', read, asyncHandler(async (req, res) => ok(res, await s.registry.listRpcEndpoints(req.query.chainId ? parse(uuid, req.query.chainId) : undefined))));
  r.post('/rpc-endpoints', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ chainId: uuid, url: z.string().url(), priority: z.number().int().min(0).max(1000).optional() }), req.body);
    return created(res, await s.registry.addRpcEndpoint(actor(req), body));
  }));
  r.post('/rpc-endpoints/:id/check', read, guards.write, asyncHandler(async (req, res) => ok(res, await s.multichain.checkRpc(parse(uuid, (req.params.id ?? ""))))));

  r.get('/assets/:id/deployments', read, asyncHandler(async (req, res) => ok(res, await s.registry.listDeployments(parse(uuid, (req.params.id ?? ""))))));
  r.post('/deployments', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        assetId: uuid,
        chainId: uuid,
        contractAddress: z.string().min(10).max(100),
        tokenStandard: z.string().max(20).optional(),
        decimals: z.number().int().min(0).max(18),
        isCanonical: z.boolean().optional(),
        treasuryAddress: z.string().max(100).optional(),
        deployedAt: z.string().datetime().optional(),
      }),
      req.body,
    );
    return created(res, await s.registry.addDeployment(actor(req), body));
  }));
  r.patch('/deployments/:id/status', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ status: z.enum(['PLANNED', 'ACTIVE', 'PAUSED', 'RETIRED']) }), req.body);
    return ok(res, await s.registry.setDeploymentStatus(actor(req), parse(uuid, (req.params.id ?? "")), body.status));
  }));

  // ---------------------------------------------------------------- Multichain: supply
  r.post('/deployments/:id/sync-supply', reserveWrite, guards.write, asyncHandler(async (req, res) =>
    ok(res, await s.multichain.syncDeploymentSupply(actor(req), parse(uuid, (req.params.id ?? ""))))));
  r.post('/deployments/:id/manual-supply', reserveWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({ totalSupply: bigintStr, circulatingSupply: bigintStr, treasuryInventory: bigintStr.optional(), note: z.string().max(500).optional() }),
      req.body,
    );
    return ok(res, await s.multichain.recordManualSupply(actor(req), {
      deploymentId: parse(uuid, (req.params.id ?? "")),
      totalSupply: BigInt(body.totalSupply),
      circulatingSupply: BigInt(body.circulatingSupply),
      treasuryInventory: body.treasuryInventory ? BigInt(body.treasuryInventory) : undefined,
      note: body.note,
    }));
  }));
  r.get('/assets/:id/supply-history', read, asyncHandler(async (req, res) => ok(res, await s.multichain.supplyHistory(parse(uuid, (req.params.id ?? ""))))));
  r.get('/multichain/status', read, asyncHandler(async (_req, res) => ok(res, await s.multichain.status())));

  // ---------------------------------------------------------------- Oracle
  r.post('/oracle/publish', reserveWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({ asset: z.string().min(3), price: decimalStr, currency: z.string().min(3).max(8).optional(), source: z.string().max(60).optional(), validMinutes: z.number().int().min(1).max(10080).optional() }),
      req.body,
    );
    return created(res, await s.oracle.publish(actor(req), { assetIdOrCode: body.asset, price: body.price, currency: body.currency, source: body.source, validMinutes: body.validMinutes }));
  }));
  r.get('/oracle/:asset/latest', read, asyncHandler(async (req, res) => ok(res, await s.oracle.latest((req.params.asset ?? "")))));
  r.get('/oracle/:asset/history', read, asyncHandler(async (req, res) => ok(res, await s.oracle.history((req.params.asset ?? "")))));
  r.post('/oracle/:publicationId/revoke', reserveWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ reason: z.string().min(3).max(500) }), req.body);
    return ok(res, await s.oracle.revoke(actor(req), parse(uuid, (req.params.publicationId ?? "")), body.reason));
  }));

  // ---------------------------------------------------------------- Treasury
  r.get('/treasury/accounts', read, asyncHandler(async (_req, res) => ok(res, await s.treasury.listAccounts())));
  r.post('/treasury/accounts', treasuryWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        institution: z.string().min(2).max(120),
        institutionCountry: z.string().length(2).optional(),
        agency: z.string().max(20).optional(),
        accountNumber: z.string().min(2).max(40),
        currency: z.string().min(3).max(8),
        holderName: z.string().min(2).max(160),
        holderDocument: z.string().min(8).max(32),
      }),
      req.body,
    );
    return created(res, await s.treasury.createAccount(actor(req), body));
  }));
  r.post('/treasury/accounts/:id/verify', treasuryWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ verificationNote: z.string().min(10).max(2000) }), req.body);
    return ok(res, await s.treasury.verifyAccount(actor(req), parse(uuid, (req.params.id ?? "")), body.verificationNote));
  }));
  r.post('/treasury/accounts/:id/suspend', treasuryWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ reason: z.string().min(3).max(500) }), req.body);
    return ok(res, await s.treasury.suspendAccount(actor(req), parse(uuid, (req.params.id ?? "")), body.reason));
  }));

  r.get('/treasury/movements', read, asyncHandler(async (req, res) => {
    const q = parse(
      z.object({ accountId: uuid.optional(), assetId: uuid.optional(), status: z.enum(['PENDING', 'CONFIRMED', 'RECONCILED', 'REJECTED']).optional(), limit: z.coerce.number().optional(), offset: z.coerce.number().optional() }),
      req.query,
    );
    const { rows, total } = await s.treasury.listMovements(q);
    return ok(res, rows, { total });
  }));
  r.post('/treasury/movements', treasuryWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        accountId: uuid,
        direction: z.enum(['IN', 'OUT']),
        kind: z.enum(['DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'YIELD', 'FEE', 'REDEMPTION_PAYOUT', 'ADJUSTMENT']),
        amountBase: bigintStr,
        currency: z.string().min(3).max(8),
        assetId: uuid.nullable().optional(),
        reference: z.string().max(160).optional(),
        counterparty: z.string().max(160).optional(),
        proofRef: z.string().max(1000).optional(),
        occurredAt: z.string().datetime().optional(),
      }),
      req.body,
    );
    const idempotencyKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
    const result = await s.treasury.createMovement(actor(req), {
      ...body,
      amountBase: BigInt(body.amountBase),
      occurredAt: body.occurredAt ? new Date(body.occurredAt) : undefined,
      idempotencyKey,
    });
    return created(res, result.movement, { approvalRequired: result.approvalRequired });
  }));
  r.post('/treasury/movements/:id/confirm', treasuryWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ proofRef: z.string().max(1000).optional() }), req.body ?? {});
    return ok(res, await s.treasury.confirmMovement(actor(req), parse(uuid, (req.params.id ?? "")), body.proofRef));
  }));
  r.post('/treasury/movements/:id/reject', treasuryWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ reason: z.string().min(3).max(500) }), req.body);
    return ok(res, await s.treasury.rejectMovement(actor(req), parse(uuid, (req.params.id ?? "")), body.reason));
  }));
  r.get('/treasury/balances', read, asyncHandler(async (req, res) =>
    ok(res, await s.treasury.balances({ assetId: req.query.assetId ? parse(uuid, req.query.assetId) : undefined }))));

  // ---------------------------------------------------------------- Aprovações (maker-checker)
  r.get('/approvals', read, asyncHandler(async (req, res) => {
    const status = req.query.status ? parse(z.enum(['PENDING', 'APPROVED', 'REJECTED', 'EXECUTED', 'EXPIRED']), req.query.status) : undefined;
    return ok(res, await s.treasury.listApprovals(status));
  }));
  r.post('/approvals/:id/approve', treasuryWrite, guards.write, asyncHandler(async (req, res) =>
    ok(res, await s.treasury.approve(actor(req), parse(uuid, (req.params.id ?? ""))))));
  r.post('/approvals/:id/reject', treasuryWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ reason: z.string().min(3).max(500) }), req.body);
    return ok(res, await s.treasury.rejectApproval(actor(req), parse(uuid, (req.params.id ?? "")), body.reason));
  }));

  // ---------------------------------------------------------------- Investments
  r.get('/investments', read, asyncHandler(async (req, res) => {
    const q = parse(z.object({ assetId: uuid.optional(), status: z.enum(['ACTIVE', 'MATURED', 'REDEEMED', 'DEFAULTED']).optional() }), req.query);
    return ok(res, await s.investments.list(q));
  }));
  r.post('/investments', investWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        assetId: uuid.nullable().optional(),
        accountId: uuid.nullable().optional(),
        institution: z.string().min(2).max(120),
        instrument: z.string().min(2).max(120),
        principalBase: bigintStr,
        currency: z.string().min(3).max(8),
        rateBps: z.number().int().min(0).max(100_000).optional(),
        rateType: z.enum(['CONTRACTED', 'ESTIMATED']).optional(),
        startDate: z.string().datetime(),
        maturityDate: z.string().datetime().nullable().optional(),
        liquidityClass: z.enum(['IMMEDIATE', 'SCHEDULED', 'AT_MATURITY']),
        liquidityDays: z.number().int().min(1).max(3650).nullable().optional(),
        riskGrade: z.string().max(10).optional(),
        notes: z.string().max(2000).optional(),
        /** true = ignora a checagem de política (exige justificativa em notes). */
        overridePolicy: z.boolean().optional(),
      }),
      req.body,
    );
    // Antes de aplicar: a operação precisa respeitar cobertura e liquidez mínima.
    if (body.assetId && !body.overridePolicy) {
      const check = await s.reserve.checkInvestmentAllowed(body.assetId, BigInt(body.principalBase), body.institution);
      if (!check.allowed) throw badRequest('POLICY_BLOCKED', `Aplicação bloqueada pela política de reservas: ${check.reasons.join(' ')}`);
    }
    return created(res, await s.investments.create(actor(req), {
      ...body,
      principalBase: BigInt(body.principalBase),
      startDate: new Date(body.startDate),
      maturityDate: body.maturityDate ? new Date(body.maturityDate) : null,
    }));
  }));
  r.get('/investments/:id', read, asyncHandler(async (req, res) => ok(res, { investment: await s.investments.get(parse(uuid, (req.params.id ?? ""))), events: await s.investments.listEvents(parse(uuid, (req.params.id ?? ""))) })));
  r.post('/investments/:id/redeem', investWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ amountBase: bigintStr, proofRef: z.string().max(1000).optional() }), req.body);
    return ok(res, await s.investments.redeem(actor(req), parse(uuid, (req.params.id ?? "")), BigInt(body.amountBase), body.proofRef));
  }));
  r.post('/investments/:id/yield-received', investWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ amountBase: bigintStr, proofRef: z.string().min(3).max(1000) }), req.body);
    return ok(res, await s.investments.recordYieldReceived(actor(req), parse(uuid, (req.params.id ?? "")), BigInt(body.amountBase), body.proofRef));
  }));
  r.post('/investments/:id/mark-accrued', investWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ accruedBase: bigintStr, note: z.string().max(500).optional() }), req.body);
    return ok(res, await s.investments.markAccruedYield(actor(req), parse(uuid, (req.params.id ?? "")), BigInt(body.accruedBase), body.note));
  }));
  r.post('/investments/sweep-maturities', investWrite, guards.write, asyncHandler(async (_req, res) => ok(res, await s.investments.sweepMaturities())));

  // ---------------------------------------------------------------- Reserve
  r.get('/reserve/:assetId/policy', read, asyncHandler(async (req, res) => ok(res, await s.reserve.getPolicy(parse(uuid, (req.params.assetId ?? ""))))));
  r.put('/reserve/:assetId/policy', reserveWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        minCoverageBps: z.number().int().min(0).max(100_000).optional(),
        minImmediateLiquidityBps: z.number().int().min(0).max(10_000).optional(),
        criticalCoverageBps: z.number().int().min(0).max(100_000).optional(),
        eligibleClasses: z.array(z.enum(['cash', 'investment_immediate', 'investment_scheduled', 'investment_at_maturity'])).optional(),
        maxInstitutionExposureBps: z.number().int().min(0).max(10_000).optional(),
      }),
      req.body,
    );
    return ok(res, await s.reserve.upsertPolicy(actor(req), parse(uuid, (req.params.assetId ?? "")), body));
  }));
  r.post('/reserve/:assetId/compute', reserveWrite, guards.write, asyncHandler(async (req, res) =>
    ok(res, await s.reserve.computeSnapshot(parse(uuid, (req.params.assetId ?? ""))))));
  r.get('/reserve/:assetId/latest', read, asyncHandler(async (req, res) => ok(res, await s.reserve.latestSnapshot(parse(uuid, (req.params.assetId ?? ""))))));
  r.get('/reserve/:assetId/history', read, asyncHandler(async (req, res) => ok(res, await s.reserve.snapshotHistory(parse(uuid, (req.params.assetId ?? ""))))));

  // ---------------------------------------------------------------- Redemptions
  r.get('/redemptions', read, asyncHandler(async (req, res) => {
    const q = parse(
      z.object({
        assetId: uuid.optional(),
        status: z.enum(['REQUESTED', 'IN_REVIEW', 'AWAITING_APPROVAL', 'AWAITING_LIQUIDITY', 'APPROVED', 'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED', 'INVESTIGATING']).optional(),
        limit: z.coerce.number().optional(),
        offset: z.coerce.number().optional(),
      }),
      req.query,
    );
    const { rows, total } = await s.redemptions.list(q);
    return ok(res, rows, { total });
  }));
  r.post('/redemptions', redemptionWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        asset: z.string().min(3),
        requesterName: z.string().min(2).max(160),
        requesterDocument: z.string().min(8).max(32),
        tokenAmountBase: bigintStr,
        destination: z.record(z.unknown()),
        sourceWallet: z.string().max(100).optional(),
        userId: uuid.nullable().optional(),
      }),
      req.body,
    );
    const idempotencyKey = typeof req.headers['idempotency-key'] === 'string' ? req.headers['idempotency-key'] : undefined;
    return created(res, await s.redemptions.request(actor(req), {
      assetIdOrCode: body.asset,
      userId: body.userId ?? null,
      requesterName: body.requesterName,
      requesterDocument: body.requesterDocument,
      tokenAmountBase: BigInt(body.tokenAmountBase),
      destination: body.destination,
      sourceWallet: body.sourceWallet,
      idempotencyKey,
    }));
  }));
  r.get('/redemptions/:id', read, asyncHandler(async (req, res) =>
    ok(res, { redemption: await s.redemptions.get(parse(uuid, (req.params.id ?? ""))), timeline: await s.redemptions.timeline(parse(uuid, (req.params.id ?? ""))) })));
  r.post('/redemptions/:id/transition', redemptionWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({ to: z.enum(['IN_REVIEW', 'AWAITING_APPROVAL', 'AWAITING_LIQUIDITY', 'PROCESSING', 'REJECTED', 'CANCELLED', 'INVESTIGATING']), note: z.string().max(1000).optional() }),
      req.body,
    );
    return ok(res, await s.redemptions.transition(actor(req), parse(uuid, (req.params.id ?? "")), body.to, body.note));
  }));
  r.post('/redemptions/:id/approve', redemptionWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ accountId: uuid }), req.body);
    return ok(res, await s.redemptions.approve(actor(req), parse(uuid, (req.params.id ?? "")), body.accountId));
  }));
  r.post('/redemptions/:id/paid', redemptionWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ paymentProofRef: z.string().min(3).max(1000), tokenReturnTx: z.string().max(120).optional() }), req.body);
    return ok(res, await s.redemptions.markPaid(actor(req), parse(uuid, (req.params.id ?? "")), body.paymentProofRef, body.tokenReturnTx));
  }));
  r.post('/redemptions/:id/token-return', redemptionWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ tokenReturnTx: z.string().min(10).max(120) }), req.body);
    return ok(res, await s.redemptions.recordTokenReturn(actor(req), parse(uuid, (req.params.id ?? "")), body.tokenReturnTx));
  }));

  // ---------------------------------------------------------------- Proof of Reserves
  r.post('/por/generate', reserveWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(
      z.object({
        asset: z.string().min(3),
        verificationLevel: z.enum(['DECLARED', 'ATTESTED', 'AUDITED']).optional(),
        attestor: z.string().max(160).optional(),
        auditor: z.string().max(160).optional(),
        documents: z.array(z.record(z.unknown())).optional(),
        publish: z.boolean().optional(),
      }),
      req.body,
    );
    return created(res, await s.por.generate(actor(req), { assetIdOrCode: body.asset, ...body }));
  }));
  r.post('/por/:id/publish', reserveWrite, guards.write, asyncHandler(async (req, res) => ok(res, await s.por.publish(actor(req), parse(uuid, (req.params.id ?? ""))))));
  r.get('/por/:asset', read, asyncHandler(async (req, res) => ok(res, await s.por.list((req.params.asset ?? "")))));

  // ---------------------------------------------------------------- Monitoramento / auditoria
  r.get('/alerts', read, asyncHandler(async (req, res) => {
    const q = parse(z.object({ status: z.enum(['OPEN', 'ACKNOWLEDGED', 'RESOLVED']).optional(), severity: z.enum(['INFO', 'WARNING', 'HIGH', 'CRITICAL']).optional() }), req.query);
    return ok(res, await s.monitoring.listAlerts(q));
  }));
  r.post('/alerts/:id/ack', read, guards.write, asyncHandler(async (req, res) => ok(res, await s.monitoring.acknowledgeAlert(parse(uuid, (req.params.id ?? "")), actor(req)))));
  r.post('/alerts/:id/resolve', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ note: z.string().max(1000).optional() }), req.body ?? {});
    return ok(res, await s.monitoring.resolveAlert(parse(uuid, (req.params.id ?? "")), actor(req), body.note));
  }));
  r.get('/exceptions', read, asyncHandler(async (req, res) => {
    const status = req.query.status ? parse(z.enum(['OPEN', 'INVESTIGATING', 'RESOLVED']), req.query.status) : undefined;
    return ok(res, await s.monitoring.listExceptions({ status }));
  }));
  r.post('/exceptions/:id/resolve', financeWrite, guards.write, asyncHandler(async (req, res) => {
    const body = parse(z.object({ resolution: z.string().min(5).max(2000), status: z.enum(['INVESTIGATING', 'RESOLVED']) }), req.body);
    return ok(res, await s.monitoring.resolveException(parse(uuid, (req.params.id ?? "")), actor(req), body.resolution, body.status));
  }));

  r.get('/audit', read, asyncHandler(async (req, res) => {
    const q = parse(z.object({ entity: z.string().max(60).optional(), entityId: z.string().max(80).optional(), actor: z.string().max(254).optional(), limit: z.coerce.number().optional(), offset: z.coerce.number().optional() }), req.query);
    const { rows, total } = await s.audit.list(q);
    return ok(res, rows, { total });
  }));
  r.get('/audit/verify-chain', read, asyncHandler(async (_req, res) => ok(res, await s.audit.verifyChain())));

  return r;
}
