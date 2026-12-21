import { badGateway, badRequest, conflict } from '../../../shared/errors.js';
import { toUnits } from '../../../shared/money.js';
import type { SolanaRpcClient } from '../../tokens/solana-rpc.js';

export interface DeliveryCheck {
  txHash: string;
  assetSymbol: string;
  /** Quantidade da ordem (string decimal, 8 casas). */
  tokenAmount: string;
  toAddress: string;
  network: string;
}

/** Confere na rede a transação que o operador informou na entrega manual. Lança se não bater. */
export interface DeliveryVerifier {
  verify(input: DeliveryCheck): Promise<void>;
}

/**
 * Verificação on-chain (Solana) da entrega manual: a transação precisa estar confirmada,
 * sem erro, e ter AUMENTADO o saldo do token certo na carteira de quem comprou em pelo
 * menos a quantidade da ordem. Lê os saldos pré/pós da transação — vale para qualquer
 * programa de transferência. Ordens em outras redes não são conferidas aqui.
 */
export class SolanaDeliveryVerifier implements DeliveryVerifier {
  private readonly mints: Map<string, string>;

  constructor(
    private readonly rpc: Pick<SolanaRpcClient, 'getTransaction'>,
    mints: Record<string, string>,
  ) {
    this.mints = new Map(Object.entries(mints).map(([sym, mint]) => [sym.toUpperCase(), mint]));
  }

  async verify(input: DeliveryCheck): Promise<void> {
    if (input.network !== 'solana') return;
    const mint = this.mints.get(input.assetSymbol.toUpperCase());
    if (!mint) {
      throw badRequest('DELIVERY_NOT_VERIFIABLE', `Não há mint configurado para ${input.assetSymbol}: a entrega não pode ser conferida na rede.`);
    }

    let tx: Awaited<ReturnType<SolanaRpcClient['getTransaction']>>;
    try {
      tx = await this.rpc.getTransaction(input.txHash);
    } catch {
      throw badGateway('CHAIN_UNAVAILABLE', 'Não foi possível consultar a rede agora. A ordem continua como PAGA; tente de novo em instantes.');
    }
    if (!tx || !tx.meta) {
      throw conflict('TX_NOT_CONFIRMED', 'Transação não encontrada ou ainda não confirmada na rede. Confira a assinatura e tente de novo.');
    }
    if (tx.meta.err) throw conflict('TX_FAILED', 'Esta transação falhou na rede — nenhum token foi entregue.');

    const sum = (list: typeof tx.meta.preTokenBalances) =>
      (list ?? [])
        .filter((b) => b.mint === mint && b.owner === input.toAddress)
        .reduce((acc, b) => acc + BigInt(b.uiTokenAmount.amount), 0n);
    const received = sum(tx.meta.postTokenBalances) - sum(tx.meta.preTokenBalances);

    const decimals = [...(tx.meta.postTokenBalances ?? []), ...(tx.meta.preTokenBalances ?? [])].find((b) => b.mint === mint)?.uiTokenAmount.decimals;
    if (decimals === undefined) {
      throw conflict('TRANSFER_MISMATCH', `A transação não movimenta ${input.assetSymbol}.`);
    }
    // A ordem guarda 8 casas; converte para as casas do mint arredondando para baixo.
    const units8 = toUnits(input.tokenAmount, 8);
    const expected = decimals >= 8 ? units8 * 10n ** BigInt(decimals - 8) : units8 / 10n ** BigInt(8 - decimals);
    if (received < expected) {
      throw conflict('TRANSFER_MISMATCH', 'A transação não entregou a quantidade da ordem na carteira de quem comprou.', {
        expectedBaseUnits: expected.toString(),
        receivedBaseUnits: received.toString(),
      });
    }
  }
}
