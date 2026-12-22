export type ChainErrorCode =
  | 'unsupported_feature'
  | 'invalid_address'
  | 'invalid_hash'
  | 'invalid_input'
  | 'not_found'
  | 'not_configured'
  | 'network_mismatch'
  | 'upstream_error'
  | 'upstream_unavailable'
  | 'rate_limited'
  | 'timeout'
  | 'data_inconsistent';

export class ChainIntelError extends Error {
  readonly code: ChainErrorCode;
  readonly network: string | undefined;
  readonly feature: string | undefined;
  readonly retriable: boolean;
  readonly details: Record<string, unknown> | undefined;
  constructor(code: ChainErrorCode, message: string, ctx: { network?: string; feature?: string; retriable?: boolean; details?: Record<string, unknown> } = {}) {
    super(message);
    this.name = 'ChainIntelError';
    this.code = code;
    this.network = ctx.network;
    this.feature = ctx.feature;
    this.retriable = ctx.retriable ?? (code === 'upstream_unavailable' || code === 'rate_limited' || code === 'timeout');
    this.details = ctx.details;
  }
}
export const isChainError = (e: unknown): e is ChainIntelError => e instanceof ChainIntelError;
