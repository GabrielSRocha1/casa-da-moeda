import type { Router } from 'express';
import type { Env } from '../../config/env.js';
import type { Database } from '../../db/client.js';
import type { Logger } from '../../shared/logger.js';
import type { AuthService } from '../auth/auth.service.js';
import { KuspAuditService } from './audit.service.js';
import { KuspInvestmentsService } from './investments.service.js';
import { kuspAdminRoutes, type KuspServices } from './kusp-admin.routes.js';
import { kuspPublicRoutes } from './kusp-public.routes.js';
import { KuspSigner } from './kusp-signer.js';
import { KuspMonitoringService } from './monitoring.service.js';
import { KuspMultichainService } from './multichain.service.js';
import { KuspOracleService } from './oracle.service.js';
import { KuspPorService } from './por.service.js';
import { KuspRbac } from './rbac.js';
import { KuspRedemptionsService } from './redemptions.service.js';
import { KuspRegistryService } from './registry.service.js';
import { KuspReserveService } from './reserve.service.js';
import { KuspTreasuryService } from './treasury.service.js';

export interface KuspModule {
  services: KuspServices;
  adminRouter: (guards: { write: import('express').RequestHandler }) => Router;
  publicRouter: () => Router;
  /** Seed idempotente (redes padrão). Chamado no boot. */
  seed: () => Promise<void>;
}

/**
 * Composição do KUSP (Kiryat Universal Stablecoin Protocol).
 * Módulo 100% aditivo: desligável por KUSP_ENABLED sem afetar nada existente.
 */
export function buildKusp(env: Env, db: Database, auth: AuthService, logger: Logger): KuspModule | null {
  if (!env.KUSP_ENABLED) {
    logger.info('KUSP: desativado por KUSP_ENABLED=false');
    return null;
  }

  let signer: KuspSigner | null = null;
  if (env.KUSP_ORACLE_SECRET_KEY) {
    try {
      signer = new KuspSigner(env.KUSP_ORACLE_SECRET_KEY);
      logger.info({ signerPubkey: signer.publicKeyBase58 }, 'KUSP: assinador Ed25519 ativo (oráculo + PoR)');
    } catch (err) {
      logger.error({ err }, 'KUSP: KUSP_ORACLE_SECRET_KEY inválida — publicações seguirão NÃO assinadas');
    }
  } else {
    logger.warn('KUSP: sem KUSP_ORACLE_SECRET_KEY — publicações de preço e PoR sairão sem assinatura (nível declarado)');
  }

  const audit = new KuspAuditService(db);
  const superadmins = env.KUSP_SUPERADMIN_EMAILS.length ? env.KUSP_SUPERADMIN_EMAILS : env.ADMIN_EMAILS;
  const rbac = new KuspRbac(db, auth, audit, superadmins, env.MFA_REQUIRED_FOR_ADMIN);
  const monitoring = new KuspMonitoringService(db, audit);
  const registry = new KuspRegistryService(db, audit);
  const oracle = new KuspOracleService(db, registry, audit, monitoring, signer, env.KUSP_PRICE_MAX_AGE_MINUTES);
  const treasury = new KuspTreasuryService(db, audit, BigInt(env.KUSP_APPROVAL_THRESHOLD_BASE));
  const investments = new KuspInvestmentsService(db, audit, monitoring);
  const reserve = new KuspReserveService(db, registry, treasury, investments, audit, monitoring);
  const redemptions = new KuspRedemptionsService(db, registry, reserve, treasury, audit, monitoring, {
    maxPerRequestBase: BigInt(env.KUSP_REDEMPTION_MAX_PER_REQUEST_BASE),
    maxPerUserDayBase: BigInt(env.KUSP_REDEMPTION_MAX_PER_USER_DAY_BASE),
  });
  const multichain = new KuspMultichainService(db, registry, audit, monitoring);
  const por = new KuspPorService(db, registry, reserve, audit, signer);

  const services: KuspServices = { rbac, audit, registry, oracle, treasury, investments, reserve, redemptions, multichain, por, monitoring };

  return {
    services,
    adminRouter: (guards) => kuspAdminRoutes(services, guards),
    publicRouter: () => kuspPublicRoutes(services),
    seed: () => registry.seedDefaultChains(),
  };
}
