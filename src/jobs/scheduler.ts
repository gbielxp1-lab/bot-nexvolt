import type { Client } from "discord.js";
import type { DB } from "../db/index";
import { getConfig } from "../config";
import { logger } from "../logger";
import { listPendingPaymentOrders, listOrdersNeedingDelivery, getDeliveryByOrder } from "../db/repositories/orders";
import { listDeliveredOrdersMissingRole } from "../db/repositories/roles";
import { getPayment } from "../services/mercadopago";
import { confirmPayment } from "../services/payment-service";
import { deliverOrder } from "../services/delivery-service";
import { assignRoleForOrder, removeExpiredRoles } from "../services/role-service";
import { runCartMaintenance } from "../services/cart-service";
import { runTicketMaintenance } from "../services/ticket-service";

const MAX_DM_ATTEMPTS = 5;

async function reconcilePendingPayments(client: Client, db: DB): Promise<void> {
  const config = getConfig();
  if (!config.mpAccessToken) return;
  const orders = listPendingPaymentOrders(db);
  for (const order of orders.slice(0, 20)) {
    if (!order.mp_payment_id) continue;
    try {
      const payment = await getPayment(config.mpAccessToken, order.mp_payment_id);
      const result = confirmPayment(db, payment);
      if (result.confirmed && result.orderId) {
        await deliverOrder(client, db, result.orderId);
      }
    } catch (err) {
      logger.warn(`Falha ao reconciliar pagamento do pedido ${order.public_id}`, err);
    }
  }
}

async function retryPendingDeliveries(client: Client, db: DB): Promise<void> {
  const orders = listOrdersNeedingDelivery(db);
  for (const order of orders) {
    const delivery = getDeliveryByOrder(db, order.id);
    if (delivery && delivery.status !== "sent" && delivery.attempts >= MAX_DM_ATTEMPTS) continue;
    try {
      await deliverOrder(client, db, order.id);
    } catch (err) {
      logger.warn(`Falha ao retentar entrega do pedido ${order.public_id}`, err);
    }
  }
}

async function retryMissingRoles(client: Client, db: DB): Promise<void> {
  const orders = listDeliveredOrdersMissingRole(db);
  for (const order of orders) {
    try {
      await assignRoleForOrder(client, db, order.id);
    } catch (err) {
      logger.warn(`Falha ao atribuir cargo do pedido ${order.id}`, err);
    }
  }
}

export function startJobs(client: Client, db: DB): NodeJS.Timeout[] {
  const timers: NodeJS.Timeout[] = [];
  timers.push(setInterval(() => void reconcilePendingPayments(client, db), 2 * 60_000));
  timers.push(setInterval(() => void retryPendingDeliveries(client, db), 5 * 60_000));
  timers.push(setInterval(() => void retryMissingRoles(client, db), 10 * 60_000));
  timers.push(setInterval(() => void removeExpiredRoles(client, db), 10 * 60_000));
  timers.push(setInterval(() => void runCartMaintenance(client, db), 10_000));
  timers.push(setInterval(() => void runTicketMaintenance(client, db), 15_000));
  // primeira execucao apos o boot (recuperacao pos-reinicio)
  setTimeout(() => {
    void retryPendingDeliveries(client, db);
    void retryMissingRoles(client, db);
    void removeExpiredRoles(client, db);
    void runCartMaintenance(client, db);
    void runTicketMaintenance(client, db);
  }, 15_000);
  return timers;
}
