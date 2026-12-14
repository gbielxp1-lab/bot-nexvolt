import type { Client } from "discord.js";
import type { DB } from "../db/index";
import { transaction } from "../db/index";
import type { DeliveryRow, OrderRow } from "../types";
import {
  createDelivery,
  getDeliveryByOrder,
  getOrderById,
  markOrderDelivered,
  markOrderDeliveryFailed,
  updateDelivery,
} from "../db/repositories/orders";
import { getKey, markKeyDelivered, reserveNextKey } from "../db/repositories/keys";
import { getVariantWithProduct } from "../db/repositories/products";
import { formatBRL, maskKey } from "../utils/text";
import { baseVars, renderTemplateByKey } from "./template-service";
import { assignRoleForOrder } from "./role-service";
import { sendLog } from "./log-service";
import { toEmbedBuilder } from "../discord/ui/embeds";
import { logger } from "../logger";

export interface DeliveryOutcome {
  ok: boolean;
  orderId: number;
  publicId?: string;
  alreadyDelivered?: boolean;
  inProgress?: boolean;
  error?: string;
}

// Impede entregas simultaneas do mesmo pedido (webhook + botao + job).
const inFlight = new Set<number>();

export async function deliverOrder(
  client: Client,
  db: DB,
  orderId: number,
  options: { forceResend?: boolean } = {},
): Promise<DeliveryOutcome> {
  if (inFlight.has(orderId)) return { ok: true, orderId, inProgress: true };
  inFlight.add(orderId);
  try {
    return await deliverOrderInner(client, db, orderId, options);
  } finally {
    inFlight.delete(orderId);
  }
}

/**
 * Garante (dentro de uma transacao) que o pedido tem uma key reservada e um
 * registro de entrega. Idempotente: nunca reserva duas keys para o mesmo pedido.
 */
export function prepareDelivery(db: DB, order: OrderRow): DeliveryRow | null {
  const existing = getDeliveryByOrder(db, order.id);
  if (existing) return existing;
  const key = reserveNextKey(db, order.variant_id, order.id);
  if (!key) return null;
  return createDelivery(db, { orderId: order.id, keyId: key.id, userId: order.user_id });
}

async function deliverOrderInner(
  client: Client,
  db: DB,
  orderId: number,
  options: { forceResend?: boolean } = {},
): Promise<DeliveryOutcome> {
  const order = getOrderById(db, orderId);
  if (!order) return { ok: false, orderId, error: "Pedido nao encontrado." };
  if (order.status === "delivered" && !options.forceResend) {
    return { ok: true, orderId, publicId: order.public_id, alreadyDelivered: true };
  }

  const delivery = transaction(db, () => prepareDelivery(db, order));
  if (!delivery) {
    logger.warn(`Pedido ${order.public_id} pago sem estoque disponivel para entrega.`);
    return { ok: false, orderId, publicId: order.public_id, error: "Sem estoque disponivel." };
  }

  const key = getKey(db, delivery.key_id);
  const variant = getVariantWithProduct(db, order.variant_id);
  if (!key || !variant) {
    return { ok: false, orderId, publicId: order.public_id, error: "Dados da entrega inconsistentes." };
  }

  try {
    const user = await client.users.fetch(order.user_id);
    const vars = baseVars(db, {
      cliente: `<@${order.user_id}>`,
      produto: variant.product_name,
      duracao: variant.duration_label,
      preco: formatBRL(order.total_cents),
      key: key.key_value,
      pedido: order.public_id,
    });
    const rendered = renderTemplateByKey(db, "delivery_success", vars);
    const dm = await user.send({ embeds: [toEmbedBuilder(rendered)] });

    transaction(db, () => {
      if (key.status === "reserved") markKeyDelivered(db, key.id);
      updateDelivery(db, order.id, {
        status: "sent",
        dmMessageId: dm.id,
        lastError: null,
        incrementAttempts: true,
      });
      markOrderDelivered(db, order.id);
    });

    await assignRoleForOrder(client, db, order.id);
    await sendLog(client, db, "key_delivered", "Key entregue na DM do comprador.", [
      { name: "Usuario", value: `<@${order.user_id}>`, inline: true },
      { name: "Pedido", value: order.public_id, inline: true },
      { name: "Produto", value: `${variant.product_name} - ${variant.duration_label}`, inline: true },
      { name: "Key", value: maskKey(key.key_value), inline: true },
    ]);
    return { ok: true, orderId, publicId: order.public_id };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    transaction(db, () => {
      updateDelivery(db, order.id, {
        status: "failed",
        lastError: message,
        incrementAttempts: true,
      });
      markOrderDeliveryFailed(db, order.id);
    });
    // Mesmo com a DM falhando, o pagamento foi confirmado: tenta o cargo.
    await assignRoleForOrder(client, db, order.id);
    await sendLog(client, db, "delivery_failed", "Falha ao enviar a key na DM.", [
      { name: "Usuario", value: `<@${order.user_id}>`, inline: true },
      { name: "Pedido", value: order.public_id, inline: true },
      { name: "Erro", value: message.slice(0, 500), inline: false },
    ]);
    return { ok: false, orderId, publicId: order.public_id, error: message };
  }
}
