// Serviço do lastro bancário: orquestra provider (saldo) → oráculo (assinatura)
// → contrato (atestação/liberação). Reaproveita a stack do backend (DI manual).
//
// Modelo de demonstração: um pool-alvo (token + lastro) definido por env, com a
// conta bancária registrada pelo bootstrap. O provider é o MockProvider, para
// você ajustar o saldo e ver a reserva reconhecida e a liberação ao vivo.

import { PublicKey } from '@solana/web3.js';
import { BankReserveClient, accountFingerprint } from './bank-reserve-client.js';
import { MockProvider } from './provider.js';
import type { Logger } from '../../shared/logger.js';

export interface BankDemoAccount {
  institution: string;
  agency: string;
  account: string;
  currency: string;
  salt: string;
}

export interface BankReserveServiceConfig {
  tokenMint: string;
  reserveMint: string;
  /** Partes da conta bancária (nunca vão on-chain; só o fingerprint vai). */
  demoAccount: BankDemoAccount;
  /** Versão de credencial ativa (deve casar com o set_credentials_ref do bootstrap). */
  credentialsVersion: number;
  reserveDecimals: number;
}

export class BankReserveService {
  readonly provider = new MockProvider();
  private readonly fingerprint: Buffer;
  private readonly itemId: string;

  constructor(
    private readonly client: BankReserveClient,
    private readonly cfg: BankReserveServiceConfig,
    private readonly logger: Logger,
  ) {
    this.fingerprint = accountFingerprint(cfg.demoAccount);
    this.itemId = `demo:${cfg.tokenMint}`;
    // Saldo inicial do mock: vazio (você "deposita" pelo painel).
    this.provider.ensure(this.itemId);
  }

  private get tokenMint(): PublicKey {
    return new PublicKey(this.cfg.tokenMint);
  }
  private get reserveMint(): PublicKey {
    return new PublicKey(this.cfg.reserveMint);
  }

  /** micro-USD a partir de um valor em dólares (string/number). */
  static usdToMicro(usd: number | string): bigint {
    const [i = '0', f = ''] = String(usd).trim().split('.');
    const frac = (f + '000000').slice(0, 6);
    return BigInt(i || '0') * 1_000_000n + BigInt(frac || '0');
  }

  async status() {
    const config = await this.client.getBankConfig();
    return {
      enabled: true,
      programId: this.client.programId.toBase58(),
      signer: this.client.signerAddress,
      cluster: 'localnet',
      tokenMint: this.cfg.tokenMint,
      reserveMint: this.cfg.reserveMint,
      oracle: { operators: this.client.oracle.publicKeys, threshold: this.client.oracle.threshold },
      configInitialized: Boolean(config),
      credentialsVersion: config ? Number(config.credentialsVersion) : null,
      credentialsRevoked: config ? Boolean(config.credentialsRevoked) : null,
      paused: config ? Boolean(config.paused) : null,
      holderCnpj: '47.509.953/0001-43',
    };
  }

  /** Estado completo da conta + visão de liquidez (tudo on-chain). */
  async view() {
    const [acc, liq] = await Promise.all([
      this.client.getBankAccount(this.tokenMint, this.reserveMint),
      this.client.getLiquidityView(this.tokenMint, this.reserveMint).catch(() => null),
    ]);
    const mock = this.provider.ensure(this.itemId);
    const statusKey = acc?.status ? Object.keys(acc.status)[0] ?? 'desconhecido' : null;
    const statusLabel: Record<string, string> = {
      pendente: 'PENDENTE',
      valido: 'VALIDO',
      vencido: 'VENCIDO',
      invalido: 'INVALIDO',
      subLastreado: 'SUB_LASTREADO',
    };
    return {
      registered: Boolean(acc),
      account: acc
        ? {
            status: statusKey ? statusLabel[statusKey] ?? statusKey : 'desconhecido',
            statusRaw: acc.status,
            paused: Boolean(acc.paused),
            lastRecordedReserveUsd: acc.lastRecordedReserveUsd?.toString(),
            releasedByBank: acc.releasedByBank?.toString(),
            releasedInWindow: acc.releasedInWindow?.toString(),
            lastSequence: acc.lastSequence?.toString(),
            lastAsOfTs: acc.lastAsOfTs?.toString(),
            credentialsVersion: Number(acc.credentialsVersion),
          }
        : null,
      liquidity: liq
        ? {
            liquidezPool: liq.liquidezPool?.toString(),
            reservaBancaria: liq.reservaBancaria?.toString(),
            liquidezTotal: liq.liquidezTotal?.toString(),
          }
        : null,
      mock: {
        availableMicro: mock.availableMicro.toString(),
        minInWindowMicro: mock.minInWindowMicro.toString(),
        invalid: mock.invalid,
      },
    };
  }

  /** Ajusta o saldo simulado (só dev): "depositar"/"sacar"/forçar inválido. */
  setMockBalance(input: { availableUsd?: number | string; minUsd?: number | string; invalid?: boolean; reason?: string }) {
    const patch: Record<string, unknown> = {};
    if (input.availableUsd !== undefined) patch.availableMicro = BankReserveService.usdToMicro(input.availableUsd);
    if (input.minUsd !== undefined) patch.minInWindowMicro = BankReserveService.usdToMicro(input.minUsd);
    if (input.invalid !== undefined) patch.invalid = input.invalid;
    if (input.reason !== undefined) patch.reason = input.reason;
    const s = this.provider.set(this.itemId, patch as never);
    return { availableMicro: s.availableMicro.toString(), minInWindowMicro: s.minInWindowMicro.toString(), invalid: s.invalid };
  }

  /** Puxa o saldo (mock), monta o relatório, assina (M-de-N) e submete a atestação. */
  async attest() {
    const own = await this.provider.verifyOwnership(this.itemId);
    if (!own.ok) throw new Error('Titular inválido/ausente no provedor — atestação recusada.');

    const config = await this.client.getBankConfig();
    if (!config) throw new Error('Config de lastro não inicializada (rode o bootstrap).');
    const windowSecs = Number(config.observationWindowSecs);
    const balance = await this.provider.getEligibleBalance(this.itemId, windowSecs);
    if (!balance.valid) throw new Error(`Relatório inválido: ${balance.reason ?? 'dado insuficiente'} — não assinado.`);

    // sequence estritamente crescente: lê o on-chain e soma 1.
    const acc = await this.client.getBankAccount(this.tokenMint, this.reserveMint);
    const lastSeq = acc ? BigInt(acc.lastSequence.toString()) : 0n;
    const sequence = lastSeq + 1n;

    const maxStaleness = Number(config.maxStalenessSecs);
    const expiresAt = balance.asOf + Math.max(maxStaleness, 3600);

    const sig = await this.client.submitAttestation({
      tokenMint: this.tokenMint,
      reserveMint: this.reserveMint,
      fingerprint: this.fingerprint,
      credentialsVersion: this.cfg.credentialsVersion,
      modoMoeda: 0, // USD_NATIVO
      segregationStatus: 0, // SEGREGADA (definido no registro)
      balance,
      sequence,
      expiresAt,
      providerId: this.provider.providerId,
    });
    this.logger.info({ sig, sequence: sequence.toString() }, 'atestação submetida');
    return { signature: sig, sequence: sequence.toString(), reserveUsd: balance.minInWindowMicro.toString() };
  }

  /** Libera `amountTokens` (unidades-base) lastreado pelo banco. */
  async release(amountBaseUnits: bigint, recipient?: string) {
    const sig = await this.client.releaseWithBankReserve({
      tokenMint: this.tokenMint,
      reserveMint: this.reserveMint,
      amount: amountBaseUnits,
      recipient: recipient ? new PublicKey(recipient) : undefined,
    });
    this.logger.info({ sig, amount: amountBaseUnits.toString() }, 'liberação por lastro bancário enviada');
    return { signature: sig };
  }

  async refresh() {
    const sig = await this.client.refreshStatus(this.tokenMint, this.reserveMint);
    return { signature: sig };
  }
}
