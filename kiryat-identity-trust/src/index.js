// Composição dos serviços. Tudo é injetável para testes e para acoplamento ao Kiryat Explorer existente.
import { Store } from './core/store.js';
import { AuditLog, ChangeHistory } from './core/audit.js';
import { NetworkRegistry } from './core/networks.js';
import { IssuerService } from './issuers.js';
import { TokenService } from './tokens.js';
import { MetadataService } from './metadata.js';
import { ManifestService } from './manifest.js';
import { PriceService } from './price.js';
import { ReservesService } from './reserves.js';
import { LiquidityService } from './liquidity.js';
import { ListingService } from './listings.js';
import { TrustService } from './trust.js';
import { AuthService } from './auth.js';
import { createIntegrations } from './integrations/products.js';
import { ServiceAuth } from './service-auth.js';

export function createKiryat({
  store = new Store(), clock = Date.now, signer = null, storages = [], chainReaders = {}, priceSources = [], priceConfig = {},
  domainVerifier, integrations = {}, reservesConfig = {}, liquidityConfig = {}, dataKey = null, minRedundancy = 2, extraNetworks = [], extraFamilies = {},
  serviceAuth: serviceAuthConfig = {}, vaultPrograms, poolFeed = null, vaultFeed = null, authConfig = {}, circulatingMaxAgeMs = null,
} = {}) {
  const audit = new AuditLog(store, clock);
  const changes = new ChangeHistory(store, clock);
  const networks = new NetworkRegistry(extraNetworks, extraFamilies);
  const ints = createIntegrations(integrations);
  const issuers = new IssuerService({ store, audit, changes, clock, networks, domainVerifier });
  const tokens = new TokenService({ store, audit, changes, clock, networks, issuers, chainReaders, ...(vaultPrograms ? { vaultPrograms } : {}), ...(circulatingMaxAgeMs ? { circulatingMaxAgeMs } : {}) });
  const manifests = new ManifestService({ store, audit, clock, signer, tokens, issuers });
  const metadata = new MetadataService({ tokens, issuers, storages, clock, audit, changes, store, minRedundancy, networks });
  const reserves = new ReservesService({ store, audit, clock, tokens, manifests, chainReaders, networks, config: reservesConfig });
  const price = new PriceService({ store, clock, tokens, sources: priceSources, config: priceConfig, audit, getCoverage: (k) => reserves.getCoverage(k) });
  const liquidity = new LiquidityService({ store, audit, clock, tokens, networks, chainReaders, poolAdapter: ints.pool.connected ? ints.pool : null, poolFeed, vaultFeed, reserves, config: liquidityConfig });
  reserves.vaultReader = (key, actor) => liquidity.refreshVault(key, actor);
  const listings = new ListingService({ store, audit, clock, tokens, manifests });
  const trust = new TrustService({ tokens, issuers, manifests, reserves, clock });
  const auth = new AuthService({ store, audit, clock, dataKey, ...authConfig });
  const serviceAuth = new ServiceAuth({ store, audit, clock, ...serviceAuthConfig });
  return { serviceAuth, store, clock, audit, changes, networks, issuers, tokens, manifests, metadata, reserves, price, liquidity, listings, trust, auth, storages, chainReaders, integrations: ints, signer };
}

export { Store } from './core/store.js';
export * from './core/errors.js';
