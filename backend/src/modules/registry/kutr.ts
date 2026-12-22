import bs58 from 'bs58';
import { z } from 'zod';
import { badRequest } from '../../shared/errors.js';

/**
 * Kiryat Universal Token Registry (KUTR) — contrato único entre Kiryat Bit, Ident e Scan.
 * Especificação e vetores de teste compartilhados: contratos/kutr/v1/ (raiz do repositório).
 * O registro em si vive no Kiryat Ident; aqui ficam só os tipos e a validação do que o Bit envia e lê.
 */
export const TOKEN_ISSUED_V2 = 'kiryat.token.issued/2' as const;
export const ASSET_SCHEMA = 'kiryat.registry.asset/1' as const;

export const KUTR_NETWORKS = ['solana', 'solana-devnet'] as const;
export type KutrNetwork = (typeof KUTR_NETWORKS)[number];
const CLUSTER_OF: Record<KutrNetwork, 'mainnet-beta' | 'devnet'> = { solana: 'mainnet-beta', 'solana-devnet': 'devnet' };

/** Converte o cluster usado nas configs do backend (FACTORY_CLUSTER) para a rede canônica. */
export function networkFromCluster(cluster: string): KutrNetwork {
  if (cluster === 'mainnet' || cluster === 'mainnet-beta') return 'solana';
  if (cluster === 'devnet') return 'solana-devnet';
  throw badRequest('UNSUPPORTED_NETWORK', `Cluster "${cluster}" não tem rede canônica no registro.`);
}
export const clusterOf = (network: KutrNetwork) => CLUSTER_OF[network];

/** Identificador canônico do ativo: rede + mint. */
export const assetIdOf = (network: KutrNetwork, mintAddress: string) => `${network}:${mintAddress}`;
/** Identificador idempotente do evento de criação: um ativo só tem UM evento de criação. */
export const tokenIssuedEventId = (network: KutrNetwork, mintAddress: string) => `kiryat.token.issued:${network}:${mintAddress}`;

const decodesTo = (len: number) => (v: string) => {
  try {
    return bs58.decode(v).length === len;
  } catch {
    return false;
  }
};
const address = z.string().refine(decodesTo(32), 'invalid_address');
const signature = z.string().refine(decodesTo(64), 'invalid');

export const TokenIssuedV2Schema = z
  .object({
    schema: z.literal(TOKEN_ISSUED_V2),
    eventId: z.string().min(8).max(200),
    occurredAt: z.string().datetime(),
    issuerId: z.string().min(1).max(80),
    token: z
      .object({
        network: z.enum(KUTR_NETWORKS),
        mintAddress: address,
        name: z.string().min(1).max(64).refine((v) => v.trim().length >= 1 && !/[\u0000-\u001f]/.test(v), 'invalid'),
        symbol: z.string().regex(/^[A-Za-z0-9$._-]{1,12}$/),
        decimals: z.number().int().min(0).max(36),
        /** Unidades mínimas, em string — nunca número de ponto flutuante. */
        supplyRaw: z.string().regex(/^\d{1,78}$/),
      })
      .strict(),
    provenance: z
      .object({
        creatorWallet: address,
        creationSignature: signature,
        programId: address.optional(),
        poolAddress: address.optional(),
        deployer: address.optional(),
      })
      .strict(),
    /** Só transação FINALIZADA vira evento: "confirmed"/"processed" ainda podem ser desfeitos pela rede. */
    confirmation: z.object({ commitment: z.literal('finalized'), slot: z.number().int().nonnegative() }).strict(),
  })
  .strict()
  .superRefine((e, ctx) => {
    if (e.eventId !== tokenIssuedEventId(e.token.network, e.token.mintAddress)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventId'], message: 'must_be_canonical' });
    }
  });
export type TokenIssuedV2 = z.infer<typeof TokenIssuedV2Schema>;

export const IssuerCandidateSchema = z
  .object({
    /** Referência OPACA do titular no Bit. Nunca documento, e-mail ou nome. */
    externalRef: z
      .string()
      .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{7,79}$/)
      .refine((v) => /[A-Za-z]/.test(v) && !v.split(/[._:-]/).some((s) => /^\d{8,}$/.test(s)), 'must_be_opaque'),
    name: z.string().min(2).max(120),
    subjectType: z.enum(['natural_person', 'legal_entity']),
  })
  .strict();
export type IssuerCandidate = z.infer<typeof IssuerCandidateSchema>;

const state = <T extends [string, ...string[]]>(values: T) => z.object({ state: z.enum(values) }).passthrough();
/** Registro canônico devolvido pelo Ident. Campos novos são tolerados (compatibilidade para frente dentro da /1). */
export const AssetRecordSchema = z
  .object({
    schema: z.literal(ASSET_SCHEMA),
    assetId: z.string(),
    network: z.enum(KUTR_NETWORKS),
    cluster: z.string(),
    mintAddress: address,
    name: z.string(),
    symbol: z.string(),
    decimals: z.number().int(),
    status: z
      .object({
        created: state(['reported', 'not_reported']),
        confirmation: state(['finalized', 'not_finalized', 'not_checked', 'not_reported', 'rejected']),
        identityRegistration: state(['registered']),
        identityVerification: state(['pending_verification', 'verified', 'suspended', 'revoked']),
        indexing: z.object({ state: z.string() }).passthrough(),
      })
      .passthrough(),
  })
  .passthrough();
export type AssetRecord = z.infer<typeof AssetRecordSchema>;

export interface FieldProblem {
  field: string;
  problem: string;
}
export function fieldProblems(error: z.ZodError): FieldProblem[] {
  return error.issues.map((i) => {
    const missing = i.code === 'invalid_type' && i.received === 'undefined';
    const unknown = i.code === 'unrecognized_keys';
    return { field: i.path.join('.') || '(body)', problem: missing ? 'required' : unknown ? `unknown_fields:${i.keys.join(',')}` : i.message };
  });
}

export interface TokenIssuedInput {
  network: KutrNetwork;
  mintAddress: string;
  name: string;
  symbol: string;
  decimals: number;
  supplyRaw: string;
  creatorWallet: string;
  creationSignature: string;
  finalizedSlot: number;
  programId?: string;
  poolAddress?: string;
  deployer?: string;
  occurredAt?: Date;
}
/** Monta o evento de criação (sem `issuerId`, que o Ident devolve ao cadastrar o candidato a emissor). Lança 400 INVALID_EVENT. */
export function buildTokenIssuedEvent(i: TokenIssuedInput): Omit<TokenIssuedV2, 'issuerId'> {
  const candidate = {
    schema: TOKEN_ISSUED_V2,
    eventId: typeof i.mintAddress === 'string' ? tokenIssuedEventId(i.network, i.mintAddress) : undefined,
    occurredAt: (i.occurredAt ?? new Date()).toISOString(),
    issuerId: 'pendente',
    token: { network: i.network, mintAddress: i.mintAddress, name: i.name, symbol: i.symbol, decimals: i.decimals, supplyRaw: i.supplyRaw },
    provenance: {
      creatorWallet: i.creatorWallet,
      creationSignature: i.creationSignature,
      ...(i.programId ? { programId: i.programId } : {}),
      ...(i.poolAddress ? { poolAddress: i.poolAddress } : {}),
      ...(i.deployer ? { deployer: i.deployer } : {}),
    },
    confirmation: { commitment: 'finalized', slot: i.finalizedSlot },
  };
  const parsed = TokenIssuedV2Schema.safeParse(candidate);
  if (!parsed.success) throw badRequest('INVALID_EVENT', 'Evento de criação de token inválido.', { fields: fieldProblems(parsed.error), schema: TOKEN_ISSUED_V2 });
  const { issuerId: _omit, ...event } = parsed.data;
  return event;
}
