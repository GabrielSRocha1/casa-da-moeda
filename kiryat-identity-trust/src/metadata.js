// MÓDULO 3 — Metadados compatíveis com wallets (Solana/Metaplex, EVM/token-list) + imagens/JSON padronizados.
import { err } from './core/errors.js';
import { sha256Hex, canonicalize } from './core/crypto.js';
import { publishRedundant, verifyRedundant } from './storage.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

/** Logo SVG padronizado 512x512 (determinístico). Wallets costumam exigir PNG: ver docs (conversão pendente de pipeline). */
export function generateStandardLogoSvg({ symbol, name }) {
  const h = parseInt(sha256Hex(`${symbol}|${name}`).slice(0, 6), 16);
  const hue = h % 360;
  const label = esc(symbol.slice(0, 5).toUpperCase());
  const size = label.length <= 3 ? 150 : label.length === 4 ? 120 : 100;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512" role="img" aria-label="${esc(name)}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},55%,22%)"/><stop offset="1" stop-color="#0A0E1A"/></linearGradient></defs>
<circle cx="256" cy="256" r="248" fill="url(#g)" stroke="hsl(${hue},60%,60%)" stroke-width="8"/>
<text x="256" y="${256 + size * 0.35}" text-anchor="middle" font-family="Sora,Inter,Arial,sans-serif" font-weight="700" font-size="${size}" fill="#F3F5FA">${label}</text>
</svg>`;
}

// Limites do padrão Metaplex Token Metadata.
export const METAPLEX_LIMITS = { name: 32, symbol: 10, uri: 200 };

export function buildMetaplexJson(token, issuer, { logoUri, manifestUri = null }) {
  return {
    name: token.name,
    symbol: token.symbol,
    description: token.description ?? `${token.name} — token emitido por ${issuer.name} e registrado no Kiryat Token Identity & Trust.`,
    image: logoUri,
    ...(token.website ? { external_url: token.website } : {}),
    attributes: [
      { trait_type: 'Issuer', value: issuer.name },
      { trait_type: 'Network', value: token.network },
      { trait_type: 'Registry', value: 'Kiryat Token Identity & Trust' },
    ],
    properties: { files: [{ uri: logoUri, type: logoUri.endsWith('.svg') ? 'image/svg+xml' : 'image/png' }], category: 'image' },
    extensions: {
      kiryat: {
        tokenId: token.tokenId, issuerId: issuer.id, mint: token.address, network: token.network,
        ...(manifestUri ? { manifest: manifestUri } : {}),
        notice: 'Metadado descritivo. O status de verificação deve ser consultado na API/manifesto assinado Kiryat, não neste arquivo.',
      },
    },
  };
}

/** Entrada no formato Token Lists (Uniswap) para EVM. */
export function buildEvmTokenListEntry(token, logoUri) {
  if (!token.chainId) throw err('NO_CHAIN_ID', 'Token EVM sem chainId.', 400);
  return {
    chainId: token.chainId, address: token.address, name: token.name, symbol: token.symbol, decimals: token.decimals,
    ...(logoUri ? { logoURI: logoUri } : {}),
    extensions: { kiryat: { tokenId: token.tokenId, issuerId: token.issuerId } },
  };
}

/** Entrada no formato do token-list legado da Solana. */
export function buildSolanaTokenListEntry(token, logoUri) {
  return {
    chainId: token.network === 'solana' ? 101 : 103, address: token.address, symbol: token.symbol, name: token.name, decimals: token.decimals,
    ...(logoUri ? { logoURI: logoUri } : {}), tags: [],
    extensions: { ...(token.website ? { website: token.website } : {}), kiryatTokenId: token.tokenId },
  };
}

export class MetadataService {
  constructor({ tokens, issuers, storages = [], clock, audit, changes, store, minRedundancy = 2, networks }) {
    Object.assign(this, { tokens, issuers, storages, clock, audit, changes, store, minRedundancy, networks });
  }

  /** Gera e publica logo + JSON padronizados em armazenamento redundante. */
  async publish(key, actor, { manifestUri = null } = {}) {
    const t = this.tokens.getByKey(key);
    const issuer = this.issuers.get(t.issuerId);
    const family = this.networks.get(t.network).family;
    if (family === 'solana') {
      if (t.name.length > METAPLEX_LIMITS.name) throw err('METAPLEX_NAME_TOO_LONG', `Metaplex limita name a ${METAPLEX_LIMITS.name} caracteres.`);
      if (t.symbol.length > METAPLEX_LIMITS.symbol) throw err('METAPLEX_SYMBOL_TOO_LONG', `Metaplex limita symbol a ${METAPLEX_LIMITS.symbol} caracteres.`);
    }
    // 1) logo
    let logoUris; let logoSha;
    if (t.logo?.uri) { logoUris = [t.logo.uri]; logoSha = t.logo.sha256; }
    else {
      const svg = Buffer.from(generateStandardLogoSvg(t));
      const pub = await publishRedundant(this.storages, svg, { ext: 'svg', contentType: 'image/svg+xml' }, this.minRedundancy);
      logoUris = pub.uris; logoSha = pub.sha256;
    }
    const logoPrimary = logoUris[0];
    // 2) JSON
    const json = family === 'solana'
      ? buildMetaplexJson(t, issuer, { logoUri: logoPrimary, manifestUri })
      : { ...buildEvmTokenListEntry(t, logoPrimary), description: t.description ?? undefined, website: t.website ?? undefined };
    const bytes = Buffer.from(canonicalize(json));
    const pub = await publishRedundant(this.storages, bytes, { ext: 'json', contentType: 'application/json' }, this.minRedundancy);
    if (family === 'solana' && pub.uris[0].length > METAPLEX_LIMITS.uri) throw err('METAPLEX_URI_TOO_LONG', `URI excede ${METAPLEX_LIMITS.uri} caracteres.`);

    let published;
    this.tokens.mutate(key, (x) => {
      x.metadata = {
        version: (x.metadata?.version ?? 0) + 1,
        standard: family === 'solana' ? 'metaplex-token-metadata' : 'erc20-token-list',
        sha256: pub.sha256, uris: pub.uris, redundancy: pub.redundancy,
        logo: { uris: logoUris, sha256: logoSha ?? null, generated: !t.logo?.uri },
        publishedAt: new Date(this.clock()).toISOString(),
        verification: { status: 'unchecked', checkedAt: null },
      };
      published = x.metadata;
    }, 'metadata_published', actor);
    this.audit.record({ actor, action: 'token.metadata_content_published', target: key, details: { sha256: pub.sha256, redundancy: pub.redundancy } });
    return { ...published, json };
  }

  /** Relê os URIs e confirma o hash. Atualiza o status de verificação. */
  async verifyPublished(key, actor = 'system') {
    const t = this.tokens.getByKey(key);
    if (!t.metadata) throw err('NO_METADATA', 'Metadados ainda não publicados.', 404);
    const checks = await verifyRedundant(this.storages, t.metadata.uris, t.metadata.sha256);
    const okCount = checks.filter((c) => c.status === 'ok').length;
    const status = okCount === 0 ? 'failed' : okCount < t.metadata.uris.length ? 'degraded' : 'ok';
    const verification = { status, checkedAt: new Date(this.clock()).toISOString(), checks };
    this.tokens.mutate(key, (x) => { x.metadata.verification = verification; }, 'metadata_verified', actor);
    return verification;
  }
}
