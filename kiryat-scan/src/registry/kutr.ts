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
