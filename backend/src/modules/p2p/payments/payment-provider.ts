import QRCode from 'qrcode';
import { buildPixBrCode } from './brcode.js';

/**
 * Contrato de um provedor de pagamento Pix.
 * - PixKeyProvider: cobrança por CHAVE Pix (BR Code com valor e txid por ordem) — produção.
 * - SimulatedPixProvider: mesma geração, com chave de sandbox — dev/test.
 * Um PSP (Asaas, Efí, Mercado Pago…) entra implementando esta interface, sem alterar o módulo P2P.
 */
export interface PixCharge {
  provider: string;
  simulated: boolean;
  txid: string;
  pixCopyPaste: string;
  expiresAt: Date;
}

export interface CreatePixChargeInput {
  orderId: string;
  txid: string;
  /** Valor em BRL com 2 casas ("150.00"). */
  amount: string;
  expiresAt: Date;
  description: string;
}

export interface PaymentProvider {
  readonly name: string;
  createPixCharge(input: CreatePixChargeInput): Promise<PixCharge>;
}

/** Gera o QR Code (PNG em data URL) a partir do "copia e cola". */
export async function pixQrCodeDataUrl(pixCopyPaste: string): Promise<string> {
  return QRCode.toDataURL(pixCopyPaste, { errorCorrectionLevel: 'M', margin: 2, width: 320 });
}

interface PixKeyConfig { pixKey: string; merchantName: string; merchantCity: string }

/**
 * Pix por CHAVE: gera, para cada ordem, um BR Code com a chave Pix do recebedor, o valor exato
 * e um txid próprio. O dinheiro cai direto na conta da chave — não há intermediário. Como não há
 * PSP avisando o recebimento, a confirmação é feita por quem confere o extrato, via
 * PATCH /api/p2p/orders/:id/status (x-webhook-secret).
 */
export class PixKeyProvider implements PaymentProvider {
  readonly name = 'PIX_CHAVE';

  constructor(private readonly cfg: PixKeyConfig) {}

  async createPixCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    const pixCopyPaste = buildPixBrCode({
      pixKey: this.cfg.pixKey,
      merchantName: this.cfg.merchantName,
      merchantCity: this.cfg.merchantCity,
      amount: input.amount,
      txid: input.txid,
      description: input.description,
    });
    return { provider: this.name, simulated: false, txid: input.txid, pixCopyPaste, expiresAt: input.expiresAt };
  }
}

/**
 * Provedor SIMULADO: gera um BR Code no formato oficial, porém com chave de sandbox.
 * Nenhum valor real é cobrado. A confirmação chega via PATCH /api/p2p/orders/:id/status.
 */
export class SimulatedPixProvider implements PaymentProvider {
  readonly name = 'SIMULATED_PIX';

  constructor(
    private readonly cfg: { pixKey: string; merchantName: string; merchantCity: string },
  ) {}

  async createPixCharge(input: CreatePixChargeInput): Promise<PixCharge> {
    const pixCopyPaste = buildPixBrCode({
      pixKey: this.cfg.pixKey,
      merchantName: this.cfg.merchantName,
      merchantCity: this.cfg.merchantCity,
      amount: input.amount,
      txid: input.txid,
      description: input.description,
    });
    return { provider: this.name, simulated: true, txid: input.txid, pixCopyPaste, expiresAt: input.expiresAt };
  }
}
