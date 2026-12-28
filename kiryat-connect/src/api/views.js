// Formato público de um token do registro. Cada campo diz de onde veio:
//   onchain   lido na rede e conferido        declared  informado pelo emissor (no Ident ou no metadado on-chain)
import { verificationOf } from '../registry/identity.js';

const field = (value, origin, extra = {}) => ({ value: value ?? null, origin: value == null ? null : origin, ...extra });

/** @param {object} t token do registro  @param {{ cluster: string, scanUrl?: string|null, identUrl?: string|null }} ctx */
export function tokenView(t, ctx) {
  const id = t.identity, registered = id?.state === 'registered';
  const meta = t.onchainMetadata;
  const name = registered && id.name ? field(id.name, 'declared', { source: 'kiryat-ident' }) : field(meta?.name, 'declared', { source: 'onchain-metadata', warning: 'Nome gravado pelo criador do token; não é prova de identidade.' });
  const symbol = registered && id.symbol ? field(id.symbol, 'declared', { source: 'kiryat-ident' }) : field(meta?.symbol, 'declared', { source: 'onchain-metadata', warning: 'Símbolo gravado pelo criador do token; não é prova de identidade.' });
  return {
    mint: t.mint, network: 'solana', cluster: ctx.cluster,
    name, symbol, decimals: t.decimals, standard: t.standard, tokenProgram: t.tokenProgram,
    emissionPath: t.emissionPath,
    verification: verificationOf(t),
    identity: id
      ? { state: id.state, status: registered ? id.status : null, tokenId: registered ? id.tokenId : null, issuerId: registered ? id.issuerId : null, logo: registered ? id.logo : null, website: registered ? id.website : null, checkedAt: id.checkedAt, stale: !!id.stale }
      : { state: 'unavailable', status: null, tokenId: null, issuerId: null, logo: null, website: null, checkedAt: null, stale: false },
    metadataUri: field(meta?.uri, 'declared', { source: 'onchain-metadata' }),
    reserve: { mint: t.contracts.reserveMint, decimals: t.contracts.reserveDecimals, asset: t.reserveAsset, origin: 'onchain' },
    // preço que o contrato gravou na criação, na moeda de reserva DESTE cofre. Não é preço de mercado.
    issuancePrice: { value: t.issuancePrice, unit: t.reserveAsset ?? t.contracts.reserveMint, origin: t.issuancePrice == null ? null : 'onchain' },
    terms: t.terms,
    presence: t.presence, firstSeenAt: t.firstSeenAt, firstSeenSlot: t.firstSeenSlot, lastSeenAt: t.lastSeenAt, lastSeenSlot: t.lastSeenSlot,
    links: {
      self: `/v1/tokens/${t.mint}`, contracts: `/v1/tokens/${t.mint}/contracts`,
      kiryatScan: ctx.scanUrl ? `${ctx.scanUrl}/n/solana/token/${t.mint}` : null,
      kiryatIdent: ctx.identUrl && registered ? `${ctx.identUrl}/api/v1/tokens/solana/${t.mint}` : null,
    },
  };
}

export function contractsView(t) {
  return {
    mint: t.mint, emissionPath: t.emissionPath, tokenProgram: t.tokenProgram,
    program: t.contracts.program, pool: t.contracts.pool, lockedTokenVault: t.contracts.lockedTokenVault, reserveVault: t.contracts.reserveVault,
    feeVault: t.contracts.feeVault, reserveMint: t.contracts.reserveMint, metadata: t.contracts.metadata, otherPools: t.otherPools ?? [],
    // só as autoridades do token; o endereço das carteiras administradoras do contrato não é publicado (decisão do responsável)
    authorities: { mint: t.authorities.mint, freeze: t.authorities.freeze }, origin: 'onchain', slot: t.lastSeenSlot,
    note: 'Endereços lidos na rede e conferidos contra os endereços derivados do programa. Autoridade null = não existe (revogada ou nunca definida).',
  };
}

// Texto vindo da rede pode começar com = + - @ e virar fórmula numa planilha: neutraliza e sempre põe aspas.
const cell = (v) => { const s = v == null ? '' : String(v); return '"' + (/^[=+\-@\t\r]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"'; };
export const CSV_COLUMNS = ['mint', 'symbol', 'name', 'decimals', 'standard', 'emission_path', 'verification', 'reserve_mint', 'reserve_asset', 'issuance_price', 'program', 'pool', 'locked_token_vault', 'reserve_vault', 'mint_authority', 'freeze_authority', 'first_seen_at', 'last_seen_slot', 'presence'];
export function registryCsv(views, records) {
  const rows = views.map((v, i) => { const t = records[i]; return [v.mint, v.symbol.value, v.name.value, v.decimals, v.standard, v.emissionPath, v.verification, v.reserve.mint, v.reserve.asset, v.issuancePrice.value, t.contracts.program, t.contracts.pool, t.contracts.lockedTokenVault, t.contracts.reserveVault, t.authorities.mint, t.authorities.freeze, v.firstSeenAt, v.lastSeenSlot, v.presence].map(cell).join(','); });
  return [CSV_COLUMNS.join(','), ...rows].join('\r\n') + '\r\n';
}
