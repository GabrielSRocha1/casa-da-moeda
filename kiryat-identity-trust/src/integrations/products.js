// MÓDULO 11 — Integração com os produtos Kiryat.
// IMPORTANTE: este repositório NÃO contém o código dos produtos existentes (Casa da Moeda, Pool, Vault, Reserve Monitor,
// Scan, Universal Blockchain Intelligence, Core). Cada produto é acoplado por um adapter com contrato explícito.
// Enquanto o adapter real não for ligado, o estado é "not_connected" e NENHUM dado é simulado.
import { err } from '../core/errors.js';

export const PRODUCT_CONTRACTS = {
  casaDaMoeda: 'push: POST /api/v1/admin/integrations/token-issued (evento kiryat.token.issued/1)',
  pool: '{ name, supports({network,address,protocol}), readPool({network,address}) -> {baseRaw,quoteRaw,ref?,volume24hUsd?} }',
  vault: '{ name, listReserveItems({network,mint}) -> ReserveItem[] com prova (bloco/slot) }',
  reserveMonitor: '{ name, listReserveItems({network,mint}) -> ReserveItem[] com prova ou providerConfirmed+evidenceRef }',
  scan: '{ name, notifyIdentityChanged({tokenKey}) } — o Scan CONSULTA a API pública; o push é opcional',
  ubi: '{ name, resolveToken({network,address}) } — enriquecimento on-chain opcional',
  core: '{ name, status() } — barramento/eventos do Kiryat Core',
};

export class NotConnectedAdapter {
  constructor(product) { this.name = product; this.connected = false; }
  status() { return { product: this.name, connected: false, reason: 'adapter_not_configured', contract: PRODUCT_CONTRACTS[this.name] ?? null }; }
  supports() { return false; }
  async readPool() { throw err('INTEGRATION_NOT_CONNECTED', `${this.name}: adapter não configurado.`, 501); }
  async listReserveItems() { throw err('INTEGRATION_NOT_CONNECTED', `${this.name}: adapter não configurado.`, 501); }
  async notifyIdentityChanged() { /* sem efeito */ }
}

export function createIntegrations(overrides = {}) {
  const out = {};
  for (const p of Object.keys(PRODUCT_CONTRACTS)) {
    const a = overrides[p];
    out[p] = a ? Object.assign(a, { connected: true }) : new NotConnectedAdapter(p);
  }
  return out;
}

export function integrationStatus(integrations) {
  return Object.entries(integrations).map(([k, a]) => (a.connected ? { product: k, connected: true, adapter: a.name ?? k } : a.status()));
}

/**
 * Evento emitido pela Casa da Moeda quando um token é criado.
 * Cria registro, publica metadados e tenta verificar — SEM conceder selos e sem inventar dados.
 * Idempotente por eventId.
 */
export async function handleTokenIssued(event, kiryat, actor = 'integration:casa-da-moeda', { allowPromote = false, publishMetadata = true } = {}) {
  const { store } = kiryat;
  if (!event?.eventId || !event.issuerId || !event.token) throw err('INVALID_EVENT', 'Evento exige eventId, issuerId e token.');
  const prev = store.get('integrationEvents', event.eventId);
  if (prev) return { ...prev, idempotent: true };

  const steps = [];
  const step = async (name, fn) => {
    try { const r = await fn(); steps.push({ step: name, status: 'ok' }); return r; }
    catch (e) { steps.push({ step: name, status: 'failed', code: e.code ?? 'ERROR', message: e.message }); return null; }
  };

  const tok = event.token;
  const reg = await step('register', () => kiryat.tokens.register({ ...tok, issuerId: event.issuerId, ...(event.provenance ? { provenance: event.provenance } : {}) }, actor));
  // Cadastro recusado NÃO é gravado como evento processado: quem enviou pode corrigir e reenviar com o mesmo eventId.
  if (!reg) return { eventId: event.eventId, tokenKey: null, steps, status: null, registered: false };
  const key = reg.key;
  for (const a of event.reserveAddresses ?? []) await step(`address:${a.role ?? 'reserve'}`, () => kiryat.tokens.addAddress(key, a.role ?? 'reserve', a, actor));
  for (const p of event.pools ?? []) await step('pool', () => kiryat.liquidity.addPool(key, p, actor));
  // Publicar metadados é ato de operador (permissão metadata.publish); credencial de serviço não publica nada.
  if (!publishMetadata) steps.push({ step: 'metadata', status: 'skipped', reason: 'REQUIRES_METADATA_PUBLISH_PERMISSION' });
  else if (kiryat.storages.length) await step('metadata', () => kiryat.metadata.publish(key, actor)); else steps.push({ step: 'metadata', status: 'skipped', reason: 'STORAGE_NOT_CONFIGURED' });
  if (kiryat.chainReaders[kiryat.networks.get(tok.network).family]) await step('verify_contract', () => kiryat.tokens.verifyContract(key, actor)); else steps.push({ step: 'verify_contract', status: 'skipped', reason: 'READER_NOT_AVAILABLE' });
  // Promoção só quando quem chamou tem a permissão de verificar tokens; o manifesto assinado NUNCA é publicado por este
  // evento: exige a rota própria (permissão manifest.publish + OTP de confirmação).
  if (allowPromote) {
    const promo = kiryat.tokens.promote(key, actor);
    steps.push({ step: 'promote', status: promo.promoted ? 'ok' : 'blocked', blockers: promo.blockers });
  } else steps.push({ step: 'promote', status: 'skipped', reason: 'REQUIRES_TOKEN_VERIFY_PERMISSION' });
  steps.push({ step: 'manifest', status: 'skipped', reason: 'REQUIRES_MANIFEST_PUBLISH_WITH_OTP' });
  steps.push({ step: 'badges', status: 'not_granted', reason: 'Selos exigem verificações e concessão administrativa; nunca automáticos.' });
  for (const name of ['scan']) { try { await kiryat.integrations[name].notifyIdentityChanged({ tokenKey: key }); } catch { /* opcional */ } }

  const out = { eventId: event.eventId, tokenKey: key, steps, status: kiryat.tokens.getByKey(key).status };
  store.put('integrationEvents', event.eventId, out);
  kiryat.audit.record({ actor, action: 'integration.token_issued', target: key, details: { eventId: event.eventId } });
  return out;
}

/** Sincroniza itens do Reserve Monitor/Vault. Os itens são reclassificados no cálculo; o adapter não pode "declarar" verificação. */
export async function syncReserveItems(kiryat, key, productName, actor) {
  const adapter = kiryat.integrations[productName];
  if (!adapter?.connected) throw err('INTEGRATION_NOT_CONNECTED', `${productName}: adapter não configurado.`, 501);
  const t = kiryat.tokens.getByKey(key);
  const items = await adapter.listReserveItems({ network: t.network, mint: t.address });
  let added = 0;
  for (const it of items) { kiryat.reserves.addItem(key, { ...it, source: it.source === 'promise' ? 'promise' : it.source }, actor, { trusted: true }); added++; /* vem do adapter conectado, não de digitação */ }
  return { added, product: productName };
}
