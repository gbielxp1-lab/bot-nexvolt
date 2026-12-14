import type { AppConfig } from "../config";
import type { DB } from "../db/index";
import type { OrderRow, VariantWithProduct } from "../types";
import { getSettingBool, getSettingNumber } from "../db/repositories/settings";
import { cancelOrder, createOrder, setOrderPix } from "../db/repositories/orders";
import { upsertUser } from "../db/repositories/users";
import { isoWithSaoPauloOffset } from "../utils/time";
import { PaymentConfigError, OutOfStockError, SalesPausedError } from "./errors";
import { createPixPayment, type PixPaymentResult } from "./mercadopago";

export interface CheckoutResult {
  order: OrderRow;
  pix: PixPaymentResult;
}

/**
 * Cria o pedido e a cobranca Pix no Mercado Pago.
 * O estoque NAO e reservado aqui: a reserva atomica acontece na confirmacao
 * do pagamento (evita key presa por pedidos abandonados). O estoque atual e
 * checado antes, para nao gerar cobrancas sem key disponivel.
 */
export async function startCheckout(
  db: DB,
  config: AppConfig,
  input: {
    variant: VariantWithProduct;
    userId: string;
    payerEmail: string;
    guildId: string | null;
    channelId: string | null;
  },
): Promise<CheckoutResult> {
  if (getSettingBool(db, "sales_paused")) throw new SalesPausedError();
  if (!config.mpAccessToken) throw new PaymentConfigError();
  if (input.variant.available_keys <= 0) throw new OutOfStockError();

  upsertUser(db, input.userId, null);

  const expirationMinutes = Math.max(1, getSettingNumber(db, "pix_expiration_minutes", 3));
  const expiresAt = new Date(Date.now() + expirationMinutes * 60_000);

  const order = createOrder(db, {
    userId: input.userId,
    variantId: input.variant.id,
    quantity: 1,
    unitPriceCents: input.variant.price_cents,
    payerEmail: input.payerEmail,
    guildId: input.guildId,
    channelId: input.channelId,
    expiresAt: expiresAt.toISOString(),
  });

  try {
    const pix = await createPixPayment(config.mpAccessToken, {
      orderPublicId: order.public_id,
      amountCents: order.total_cents,
      description: `${input.variant.product_name} - ${input.variant.duration_label}`,
      payerEmail: input.payerEmail,
      // Sem PUBLIC_BASE_URL (teste local), o Mercado Pago nao recebe webhook:
      // o status e confirmado consultando a API (botao "Verificar pagamento" e job de reconciliacao).
      notificationUrl: config.publicBaseUrl ? `${config.publicBaseUrl}/webhook/mercadopago` : undefined,
      dateOfExpiration: isoWithSaoPauloOffset(expiresAt),
      discordUserId: input.userId,
      variantId: input.variant.id,
    });
    setOrderPix(db, order.id, pix.id, pix.qrCode, pix.qrCodeBase64);
    const updated: OrderRow = { ...order, mp_payment_id: pix.id, pix_code: pix.qrCode, pix_qr_base64: pix.qrCodeBase64 };
    return { order: updated, pix };
  } catch (err) {
    cancelOrder(db, order.id);
    throw err;
  }
}
