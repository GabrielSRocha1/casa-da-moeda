// Kiryat Universal Token Registry (KUTR) — contrato único entre Kiryat Bit, Ident e Scan.
// NÃO é um segundo registro: é a projeção canônica e versionada do registro de tokens que já existe aqui.
// Especificação e vetores de teste compartilhados: contratos/kutr/v1/ (raiz do repositório).
import { err } from './core/errors.js';
import { SOLANA_PROGRAMS } from './chain/readers.js';

export const ASSET_SCHEMA = 'kiryat.registry.asset/1';
export const TOKEN_ISSUED_V1 = 'kiryat.token.issued/1';
export const TOKEN_ISSUED_V2 = 'kiryat.token.issued/2';

/** Identificador canônico do ativo: rede + mint. É a mesma chave do registro de tokens. */
export const assetIdOf = (network, mintAddress) => `${network}:${mintAddress}`;
/** Identificador idempotente do evento de criação: um ativo só pode ter UM evento de criação. */
export const tokenIssuedEventId = (network, mintAddress) => `kiryat.token.issued:${network}:${mintAddress}`;

const TOKEN_PROGRAM_BY_STANDARD = { 'SPL Token': SOLANA_PROGRAMS.token, 'Token-2022': SOLANA_PROGRAMS.token2022 };
const SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;
const SYMBOL_RE = /^[A-Za-z0-9$._-]{1,12}$/;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Valida o evento kiryat.token.issued/2 e devolve a forma interna. Lista TODOS os campos com problema de uma vez
 * (INVALID_EVENT, 400, details.fields) para quem envia corrigir sem tentativa e erro.
 */
export function validateTokenIssuedV2(body, networks) {
  const fields = [];
  const bad = (field, problem) => { fields.push({ field, problem }); return null; };
  const str = (v, field, { min = 1, max = 200 } = {}) => (typeof v === 'string' && v.length >= min && v.length <= max ? v : bad(field, v === undefined || v === null ? 'required' : 'invalid'));
  if (!isObj(body)) throw err('INVALID_EVENT', 'Evento deve ser um objeto JSON.', 400, { fields: [{ field: '(body)', problem: 'required' }] });
  if (body.schema !== TOKEN_ISSUED_V2) bad('schema', body.schema === undefined ? 'required' : 'unsupported');
  const eventId = str(body.eventId, 'eventId', { min: 8 });
  const issuerId = str(body.issuerId, 'issuerId', { max: 80 });
  const occurredAt = typeof body.occurredAt === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(body.occurredAt) && !Number.isNaN(Date.parse(body.occurredAt)) ? new Date(body.occurredAt).toISOString() : bad('occurredAt', body.occurredAt === undefined ? 'required' : 'invalid');

  const t = isObj(body.token) ? body.token : (bad('token', 'required'), {});
  let network = null;
  if (typeof t.network !== 'string') bad('token.network', t.network === undefined ? 'required' : 'invalid');
  else { try { const n = networks.get(t.network); if (n.status !== 'supported' || n.family !== 'solana') bad('token.network', 'unsupported'); else network = t.network; } catch { bad('token.network', 'unknown'); } }
  const address = (v, field, required) => {
    if (v === undefined || v === null || v === '') return required ? bad(field, 'required') : null;
    if (!network) return null; // sem rede válida não há como validar o formato; o erro da rede já foi apontado
    try { return networks.normalizeAddress(network, v); } catch { return bad(field, 'invalid_address'); }
  };
  const mintAddress = address(t.mintAddress, 'token.mintAddress', true);
  const name = typeof t.name === 'string' && t.name.trim().length >= 1 && t.name.length <= 64 && !/[\u0000-\u001f]/.test(t.name) ? t.name : bad('token.name', t.name === undefined ? 'required' : 'invalid');
  const symbol = typeof t.symbol === 'string' && SYMBOL_RE.test(t.symbol) ? t.symbol : bad('token.symbol', t.symbol === undefined ? 'required' : 'invalid');
  const decimals = Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 36 ? t.decimals : bad('token.decimals', t.decimals === undefined ? 'required' : 'invalid');
  const supplyRaw = typeof t.supplyRaw === 'string' && /^\d{1,78}$/.test(t.supplyRaw) ? t.supplyRaw : bad('token.supplyRaw', t.supplyRaw === undefined ? 'required' : 'invalid');

  const p = isObj(body.provenance) ? body.provenance : (bad('provenance', 'required'), {});
  const creatorWallet = address(p.creatorWallet, 'provenance.creatorWallet', true);
  const programId = address(p.programId, 'provenance.programId', false);
  const poolAddress = address(p.poolAddress, 'provenance.poolAddress', false);
  const deployer = address(p.deployer, 'provenance.deployer', false);
  const creationSignature = typeof p.creationSignature === 'string' && SIG_RE.test(p.creationSignature) ? p.creationSignature : bad('provenance.creationSignature', p.creationSignature === undefined ? 'required' : 'invalid');

  const c = isObj(body.confirmation) ? body.confirmation : (bad('confirmation', 'required'), {});
  if (isObj(body.confirmation)) {
    // Só evento de transação FINALIZADA é aceito; "confirmed"/"processed" ainda podem ser desfeitos pela rede.
    if (c.commitment !== 'finalized') bad('confirmation.commitment', c.commitment === undefined ? 'required' : 'must_be_finalized');
    if (!(Number.isSafeInteger(c.slot) && c.slot >= 0)) bad('confirmation.slot', c.slot === undefined ? 'required' : 'invalid');
  }
  if (eventId && network && mintAddress && eventId !== tokenIssuedEventId(network, mintAddress)) bad('eventId', 'must_be_canonical');

  if (fields.length) throw err('INVALID_EVENT', `Evento inválido: ${fields.map((f) => `${f.field} (${f.problem})`).join(', ')}.`, 400, { fields, schema: TOKEN_ISSUED_V2 });
  return {
    schema: TOKEN_ISSUED_V2, eventId, occurredAt, issuerId, assetId: assetIdOf(network, mintAddress),
    token: { network, address: mintAddress, name, symbol, decimals, totalSupplyRaw: supplyRaw },
    provenance: { programId, poolAddress, creatorWallet, deployer, creationSignature },
    reportedConfirmation: { commitment: 'finalized', slot: c.slot },
  };
}

/**
 * Registro canônico do ativo (kiryat.registry.asset/1). Cada dimensão de status tem UMA fonte e nunca é inferida de outra:
 *   created (plataforma) · confirmation (rede, conferida aqui) · identityRegistration / identityVerification (Ident) · indexing (Scan).
 */
export function assetRecord(k, t) {
  const net = k.networks.get(t.network);
  const c = t.verification.contract; const obs = c.observed ?? null;
  const p = t.provenance ?? null; const pv = p?.verification ?? null; const tx = pv?.creationTx ?? null;
  const ctl = c.control ?? null; const pda = ctl?.pda?.ok ? ctl.pda : null;
  const issuer = k.store.get('issuers', t.issuerId);
  const roles = k.tokens.roles(t);
  const onchain = (v) => (obs ? v : null);
  let confirmation;
  if (!p?.creationSignature) confirmation = { state: 'not_reported' };
  else if (!tx) confirmation = { state: 'not_checked' };
  else if (tx.ok) confirmation = { state: 'finalized', slot: tx.slot ?? null, blockTime: tx.blockTime ?? null };
  else if (tx.reason === 'CREATION_TX_NOT_FINALIZED_OR_NOT_FOUND') confirmation = { state: 'not_finalized' };
  else confirmation = { state: 'rejected', reason: tx.reason, slot: tx.slot ?? null };
  return {
    schema: ASSET_SCHEMA,
    assetId: t.key,
    network: t.network, chain: net.family, cluster: net.networkId,
    mintAddress: t.address,
    // O programa do token só é afirmado depois de lido na rede; antes disso o padrão é apenas o declarado no cadastro.
    tokenProgram: obs ? TOKEN_PROGRAM_BY_STANDARD[obs.standard] ?? null : null, tokenStandard: obs?.standard ?? t.standard, tokenStandardSource: obs ? 'onchain' : 'declared',
    name: t.name, symbol: t.symbol, decimals: t.decimals,
    metadataUri: obs?.metadata?.uri ?? null,
    supply: { raw: t.totalSupplyRaw, source: t.supplySource?.source === 'onchain' ? 'onchain' : 'declared', slot: t.supplySource?.observedAt?.slot ?? null },
    creator: roles.creator ?? null,
    authorities: {
      mint: onchain(obs?.authorities?.mintAuthority ?? null), freeze: onchain(obs?.authorities?.freezeAuthority ?? null), update: onchain(obs?.authorities?.updateAuthority ?? null),
      poolAuthority: pda?.controller ?? null, programUpgrade: pda?.programUpgrade?.upgradeAuthority ?? null,
      source: obs ? 'onchain' : 'not_checked', slot: obs?.observedAt?.slot ?? null,
    },
    vaultAddress: pda?.tokenVault ?? null, quoteVaultAddress: pda?.quoteVault ?? null,
    poolAddress: pda?.pool ?? (pv?.fields?.poolAddress ? p.poolAddress : null),
    programId: pda?.program?.programId ?? (pv?.fields?.programId ? p.programId : null),
    creationSignature: p?.creationSignature ?? null,
    status: {
      created: p ? { state: 'reported', reportedBy: p.platform ?? null, at: p.declaredAt ?? null } : { state: 'not_reported' },
      confirmation: { ...confirmation, signature: p?.creationSignature ?? null, checkedAt: pv?.checkedAt ?? null, source: 'onchain' },
      onchain: { state: c.status === 'not_checked' ? 'not_checked' : obs ? 'observed' : 'not_observed', contract: c.status, slot: obs?.observedAt?.slot ?? null, checkedAt: c.checkedAt ?? null },
      identityRegistration: { state: 'registered', registeredAt: t.registeredAt, issuerId: t.issuerId, source: 'kiryat-ident' },
      identityVerification: { state: k.tokens.effectiveStatus(t), issuer: issuer?.verification.status ?? null, controlProven: ctl?.proven === true, controlMethod: ctl?.method ?? null, source: 'kiryat-ident' },
      // O Ident não indexa nada: quem informa esta dimensão é o Scan, ao compor a sua resposta.
      indexing: { state: 'not_reported', source: 'kiryat-scan' },
    },
    updatedAt: t.updatedAt ?? t.registeredAt,
  };
}

export const FEED_SCHEMA = 'kiryat.registry.feed/1';
export const FEED_ITEM_SCHEMA = 'kiryat.registry.identity/1';

/**
 * Perfil de identidade de um ativo para quem CONSOME o registro (o Kiryat Scan): o registro canônico + o que só o Ident
 * sabe (emissor, logo declarado, endereços associados). Só campos que a API pública do Ident já expõe — nenhuma referência
 * do titular, nenhum documento. `revision` muda sempre que qualquer parte muda: é como o consumidor detecta alterações.
 */
export function identityProfile(k, t, sha256Hex) {
  const asset = assetRecord(k, t);
  const i = k.store.get('issuers', t.issuerId);
  const identity = {
    source: 'kiryat-ident',
    issuer: i ? {
      id: i.id, name: i.name,
      subjectType: i.origin?.subjectType ?? null, registeredVia: i.origin?.clientId ?? null,
      verification: i.verification.status,
      verifiedDomains: (i.officialDomains ?? []).filter((d) => d.verification?.status === 'verified').map((d) => d.domain),
      identityAttestations: (i.identityAttestations ?? []).filter((a) => a.status === 'approved').map((a) => ({ provider: a.provider, level: a.level ?? null })),
    } : null,
    website: t.website ?? null,
    logo: t.metadata?.logo?.uris?.[0] ? { uri: t.metadata.logo.uris[0], sha256: t.metadata.logo.sha256 ?? null } : t.logo?.uri ? { uri: t.logo.uri, sha256: t.logo.sha256 ?? null } : null,
    addresses: (t.addresses ?? []).map((a) => ({ role: a.role, network: a.network, address: a.address, label: a.label ?? null, verified: a.verification?.status === 'verified' })),
    statusReason: t.statusReason ?? null,
  };
  return { schema: FEED_ITEM_SCHEMA, assetId: asset.assetId, revision: sha256Hex(JSON.stringify([asset, identity])), asset, identity };
}

/** Página do registro, em ordem estável de assetId. `cursor` é o último assetId da página anterior. */
export function registryFeed(k, { cursor = null, limit = 50 } = {}, sha256Hex) {
  const n = Math.min(200, Math.max(1, Number.isInteger(limit) ? limit : 50));
  const all = k.tokens.all().sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const rest = cursor ? all.filter((t) => t.key > cursor) : all;
  const page = rest.slice(0, n);
  return { schema: FEED_SCHEMA, total: all.length, items: page.map((t) => identityProfile(k, t, sha256Hex)), nextCursor: rest.length > n ? page[page.length - 1].key : null };
}
