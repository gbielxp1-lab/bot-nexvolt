import type { DB } from "../db/index";
import { transaction } from "../db/index";
import type { MpPaymentInfo } from "./mercadopago";
import { isPaymentApproved } from "./mercadopago";
import {
  getOrderById,
  getOrderByMpPaymentId,
  getOrderByPublicId,
  markOrderCancelledByPayment,
  markOrderPaid,
  upsertPayment,
} from "../db/repositories/orders";
import { prepareDelivery } from "./delivery-service";
import { logger } from "../logger";

export interface ConfirmResult {
  confirmed: boolean;
  alreadyProcessed: boolean;
  orderId?: number;
  publicId?: string;
  reason?: string;
}

/**
 * Confirma um pagamento a partir de dados obtidos DIRETAMENTE da API do
 * Mercado Pago (nunca do corpo do webhook). Valida pedido e valor, registra o
 * pagamento de forma idempotente e reserva a key em uma unica transacao.
 */
export function confirmPayment(db: DB, payment: MpPaymentInfo): ConfirmResult {
  const order =
    (payment.externalReference ? getOrderByPublicId(db, payment.externalReference) : undefined) ??
    getOrderByMpPaymentId(db, payment.id);
  if (!order) {
    logger.warn(`Pagamento ${payment.id} sem pedido correspondente (external_reference=${payment.externalReference}).`);
    return { confirmed: false, alreadyProcessed: false, reason: "order_not_found" };
  }
  if (order.total_cents !== payment.totalCents) {
    logger.error(
      `Divergencia de valor no pedido ${order.public_id}: esperado ${order.total_cents}, pago ${payment.totalCents}. Nao confirmando.`,
    );
    return { confirmed: false, alreadyProcessed: false, orderId: order.id, publicId: order.public_id, reason: "amount_mismatch" };
  }
  if (!isPaymentApproved(payment.status)) {
    upsertPayment(db, {
      orderId: order.id,
      mpPaymentId: payment.id,
      status: payment.status,
      statusDetail: payment.statusDetail,
      amountCents: payment.totalCents,
      rawPayload: JSON.stringify(payment.raw),
    });
    if (["cancelled", "rejected", "expired"].includes(payment.status)) {
      markOrderCancelledByPayment(db, order.id);
    }
    return { confirmed: false, alreadyProcessed: false, orderId: order.id, publicId: order.public_id, reason: `status_${payment.status}` };
  }

  return transaction(db, () => {
    upsertPayment(db, {
      orderId: order.id,
      mpPaymentId: payment.id,
      status: payment.status,
      statusDetail: payment.statusDetail,
      amountCents: payment.totalCents,
      rawPayload: JSON.stringify(payment.raw),
    });
    const transitioned = markOrderPaid(db, order.id);
    const current = getOrderById(db, order.id)!;
    // Garante key reservada + registro de entrega mesmo se o bot caiu
    // entre a confirmacao e a entrega (recuperacao pos-reinicio).
    prepareDelivery(db, current);
    return {
      confirmed: true,
      alreadyProcessed: !transitioned,
      orderId: order.id,
      publicId: order.public_id,
    };
  });
}
