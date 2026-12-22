/**
 * Kiryat Universal Token Registry (KUTR) — contrato único entre Kiryat Bit, Ident e Scan.
 * Especificação e vetores de teste compartilhados: contratos/kutr/v1/ (raiz do repositório).
 * O Scan só LÊ o registro (que vive no Kiryat Ident) e acrescenta a única dimensão que é dele: a indexação.
 */
export const ASSET_SCHEMA = 'kiryat.registry.asset/1';
export const KUTR_NETWORKS = ['solana', 'solana-devnet'] as const;
export type KutrNetwork = (typeof KUTR_NETWORKS)[number];
export const KUTR_CLUSTER: Record<KutrNetwork, string> = { solana: 'mainnet-beta', 'solana-devnet': 'devnet' };

export const isKutrNetwork = (v: string): v is KutrNetwork => (KUTR_NETWORKS as readonly string[]).includes(v);
/** Identificador canônico do ativo: rede + mint. */
export const assetIdOf = (network: KutrNetwork, mintAddress: string): string => `${network}:${mintAddress}`;

/** Registro canônico devolvido pelo Ident. Só o que o Scan usa é tipado; o resto passa adiante sem alteração. */
export interface AssetRecord {
  schema: string;
  assetId: string;
  network: string;
  mintAddress: string;
  status: Record<string, { state: string } & Record<string, unknown>>;
  [k: string]: unknown;
}
/** Confere o mínimo do contrato antes de repassar: resposta fora do contrato nunca é exibida como registro. */
export function isAssetRecord(v: unknown, expectedAssetId: string): v is AssetRecord {
  const o = v as AssetRecord | null;
  if (!o || typeof o !== 'object' || o.schema !== ASSET_SCHEMA || o.assetId !== expectedAssetId) return false;
  const s = o.status as Record<string, { state?: unknown }> | undefined;
  return !!s && typeof s === 'object' && ['created', 'confirmation', 'identityRegistration', 'identityVerification', 'indexing'].every((k) => typeof s[k]?.state === 'string');
}

export const FEED_SCHEMA = 'kiryat.registry.feed/1';
export const FEED_ITEM_SCHEMA = 'kiryat.registry.identity/1';
/** O que só o Ident sabe sobre o ativo. Nada aqui é dado da blockchain. */
export interface IdentityExtras {
  source: string;
  issuer: { id: string; name: string | null; subjectType: string | null; registeredVia: string | null; verification: string; verifiedDomains: string[]; identityAttestations: { provider: string; level: string | null }[] } | null;
  website: string | null;
  logo: { uri: string; sha256: string | null } | null;
  addresses: { role: string; network: string; address: string; label: string | null; verified: boolean }[];
  statusReason: string | null;
}
export interface FeedItem { schema: string; assetId: string; revision: string; asset: AssetRecord; identity: IdentityExtras }
const strOrNull = (v: unknown): boolean => v === null || typeof v === 'string';
/** Item da listagem dentro do contrato: qualquer coisa fora dele é descartada, nunca exibida. */
export function isFeedItem(v: unknown): v is FeedItem {
  const o = v as FeedItem | null;
  if (!o || typeof o !== 'object' || o.schema !== FEED_ITEM_SCHEMA || typeof o.assetId !== 'string' || typeof o.revision !== 'string' || !/^[0-9a-f]{64}$/.test(o.revision)) return false;
  if (!isAssetRecord(o.asset, o.assetId)) return false;
  const i = o.identity;
  if (!i || typeof i !== 'object' || !Array.isArray(i.addresses) || !strOrNull(i.website) || !strOrNull(i.statusReason)) return false;
  if (i.logo !== null && (typeof i.logo !== 'object' || typeof i.logo.uri !== 'string' || !strOrNull(i.logo.sha256))) return false;
  if (i.issuer !== null && (typeof i.issuer !== 'object' || typeof i.issuer.id !== 'string' || typeof i.issuer.verification !== 'string' || !strOrNull(i.issuer.name) || !Array.isArray(i.issuer.verifiedDomains) || !Array.isArray(i.issuer.identityAttestations))) return false;
  return i.addresses.every((a) => a && typeof a === 'object' && typeof a.role === 'string' && typeof a.address === 'string');
}
