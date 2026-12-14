import type { DeliveryRow, OrderDetails, OrderRow, PaymentRow } from "../../types";
import { nowIso, randomPublicId } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export interface CreateOrderInput {
  userId: string;
  variantId: number;
  quantity: number;
  unitPriceCents: number;
  payerEmail?: string | null;
  guildId?: string | null;
  channelId?: string | null;
  expiresAt?: string | null;
}

export function createOrder(db: DB, input: CreateOrderInput): OrderRow {
  const ts = nowIso();
  let publicId = randomPublicId();
  // colisao probabilisticamente improvavel, mas garantimos unicidade
  while (get(db, "SELECT 1 FROM orders WHERE public_id = ?", publicId)) {
    publicId = randomPublicId();
  }
  const total = input.unitPriceCents * input.quantity;
  const r = run(
    db,
    `INSERT INTO orders (public_id, user_id, variant_id, quantity, unit_price_cents, total_cents, status, payer_email, guild_id, channel_id, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    publicId,
    input.userId,
    input.variantId,
    input.quantity,
    input.unitPriceCents,
    total,
    input.payerEmail ?? null,
    input.guildId ?? null,
    input.channelId ?? null,
    input.expiresAt ?? null,
    ts,
    ts,
  );
  return getOrderById(db, r.lastInsertRowid)!;
}

export function getOrderById(db: DB, id: number): OrderRow | undefined {
  return get<OrderRow>(db, "SELECT * FROM orders WHERE id = ?", id);
}

export function getOrderByPublicId(db: DB, publicId: string): OrderRow | undefined {
  return get<OrderRow>(db, "SELECT * FROM orders WHERE public_id = ?", publicId);
}

export function getOrderByMpPaymentId(db: DB, mpPaymentId: string): OrderRow | undefined {
  return get<OrderRow>(db, "SELECT * FROM orders WHERE mp_payment_id = ?", mpPaymentId);
}

export function getOrderDetails(db: DB, publicId: string): OrderDetails | undefined {
  return get<OrderDetails>(
    db,
    `SELECT o.*, p.name AS product_name, v.duration_label, v.product_id,
       k.key_value, k.status AS key_status,
       d.status AS delivery_status, d.last_error AS delivery_error
     FROM orders o
     JOIN variants v ON v.id = o.variant_id
     JOIN products p ON p.id = v.product_id
     LEFT JOIN keys k ON k.order_id = o.id
     LEFT JOIN deliveries d ON d.order_id = o.id
     WHERE o.public_id = ?`,
    publicId,
  );
}

export function setOrderPix(
  db: DB,
  orderId: number,
  mpPaymentId: string,
  pixCode: string,
  pixQrBase64: string | null,
): void {
  run(
    db,
    "UPDATE orders SET mp_payment_id = ?, pix_code = ?, pix_qr_base64 = ?, updated_at = ? WHERE id = ?",
    mpPaymentId,
    pixCode,
    pixQrBase64,
    nowIso(),
    orderId,
  );
}

export function setOrderMessage(
  db: DB,
  orderId: number,
  channelId: string | null,
  messageId: string | null,
): void {
  run(
    db,
    "UPDATE orders SET channel_id = ?, message_id = ?, updated_at = ? WHERE id = ?",
    channelId,
    messageId,
    nowIso(),
    orderId,
  );
}

/**
 * Marca o pedido como pago apenas UMA vez (pending/cancelled -> paid).
 * Cancelled tambem e aceito: se o cliente pagou mesmo apos o Pix expirar,
 * o dinheiro entrou e a entrega deve acontecer.
 * Retorna true se a transicao aconteceu agora.
 */
export function markOrderPaid(db: DB, orderId: number): boolean {
  const ts = nowIso();
  const r = run(
    db,
    "UPDATE orders SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending','cancelled')",
    ts,
    ts,
    orderId,
  );
  return r.changes === 1;
}

/** Cancela um pedido ainda pendente quando o Mercado Pago informa Pix expirado/recusado. */
export function markOrderCancelledByPayment(db: DB, orderId: number): boolean {
  return (
    run(
      db,
      "UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'",
      nowIso(),
      orderId,
    ).changes === 1
  );
}

export function markOrderDelivered(db: DB, orderId: number): void {
  const ts = nowIso();
  run(
    db,
    "UPDATE orders SET status = 'delivered', delivered_at = ?, updated_at = ? WHERE id = ?",
    ts,
    ts,
    orderId,
  );
}

export function markOrderDeliveryFailed(db: DB, orderId: number): void {
  run(
    db,
    "UPDATE orders SET status = 'delivery_failed', updated_at = ? WHERE id = ? AND status IN ('paid','delivery_failed')",
    nowIso(),
    orderId,
  );
}

export function cancelOrder(db: DB, orderId: number): boolean {
  return (
    run(
      db,
      "UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'",
      nowIso(),
      orderId,
    ).changes === 1
  );
}

export function listUserOrders(db: DB, userId: string, limit = 10): OrderDetails[] {
  return all<OrderDetails>(
    db,
    `SELECT o.*, p.name AS product_name, v.duration_label, v.product_id,
       k.key_value, k.status AS key_status,
       d.status AS delivery_status, d.last_error AS delivery_error
     FROM orders o
     JOIN variants v ON v.id = o.variant_id
     JOIN products p ON p.id = v.product_id
     LEFT JOIN keys k ON k.order_id = o.id
     LEFT JOIN deliveries d ON d.order_id = o.id
     WHERE o.user_id = ?
     ORDER BY o.id DESC LIMIT ?`,
    userId,
    limit,
  );
}

export function listRecentOrders(db: DB, limit = 20): OrderDetails[] {
  return all<OrderDetails>(
    db,
    `SELECT o.*, p.name AS product_name, v.duration_label, v.product_id,
       k.key_value, k.status AS key_status,
       d.status AS delivery_status, d.last_error AS delivery_error
     FROM orders o
     JOIN variants v ON v.id = o.variant_id
     JOIN products p ON p.id = v.product_id
     LEFT JOIN keys k ON k.order_id = o.id
     LEFT JOIN deliveries d ON d.order_id = o.id
     ORDER BY o.id DESC LIMIT ?`,
    limit,
  );
}

export function listPendingPaymentOrders(db: DB, maxAgeHours = 48): OrderRow[] {
  const threshold = new Date(Date.now() - maxAgeHours * 3_600_000).toISOString();
  return all<OrderRow>(
    db,
    `SELECT * FROM orders
     WHERE status = 'pending' AND mp_payment_id IS NOT NULL
       AND created_at >= ?
     ORDER BY id`,
    threshold,
  );
}

export function listOrdersNeedingDelivery(db: DB, limit = 50): OrderRow[] {
  return all<OrderRow>(
    db,
    `SELECT * FROM orders WHERE status IN ('paid','delivery_failed') ORDER BY id LIMIT ?`,
    limit,
  );
}

// ------------------------- payments -------------------------

export function upsertPayment(
  db: DB,
  input: {
    orderId: number;
    mpPaymentId: string;
    status: string;
    statusDetail: string | null;
    amountCents: number;
    rawPayload: string | null;
  },
): PaymentRow {
  const ts = nowIso();
  const existing = get<PaymentRow>(
    db,
    "SELECT * FROM payments WHERE mp_payment_id = ?",
    input.mpPaymentId,
  );
  if (existing) {
    run(
      db,
      "UPDATE payments SET status = ?, status_detail = ?, amount_cents = ?, raw_payload = ?, updated_at = ? WHERE mp_payment_id = ?",
      input.status,
      input.statusDetail,
      input.amountCents,
      input.rawPayload,
      ts,
      input.mpPaymentId,
    );
  } else {
    run(
      db,
      `INSERT INTO payments (order_id, mp_payment_id, status, status_detail, amount_cents, raw_payload, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      input.orderId,
      input.mpPaymentId,
      input.status,
      input.statusDetail,
      input.amountCents,
      input.rawPayload,
      ts,
      ts,
    );
  }
  return get<PaymentRow>(db, "SELECT * FROM payments WHERE mp_payment_id = ?", input.mpPaymentId)!;
}

export function getPaymentByMpId(db: DB, mpPaymentId: string): PaymentRow | undefined {
  return get<PaymentRow>(db, "SELECT * FROM payments WHERE mp_payment_id = ?", mpPaymentId);
}

// ------------------------- deliveries -------------------------

export function createDelivery(
  db: DB,
  input: { orderId: number; keyId: number; userId: string },
): DeliveryRow {
  const ts = nowIso();
  const r = run(
    db,
    `INSERT INTO deliveries (order_id, key_id, user_id, status, attempts, created_at, updated_at)
     VALUES (?, ?, ?, 'pending', 0, ?, ?)`,
    input.orderId,
    input.keyId,
    input.userId,
    ts,
    ts,
  );
  return get<DeliveryRow>(db, "SELECT * FROM deliveries WHERE id = ?", r.lastInsertRowid)!;
}

export function getDeliveryByOrder(db: DB, orderId: number): DeliveryRow | undefined {
  return get<DeliveryRow>(db, "SELECT * FROM deliveries WHERE order_id = ?", orderId);
}

export function updateDelivery(
  db: DB,
  orderId: number,
  patch: {
    status?: "pending" | "sent" | "failed";
    dmMessageId?: string | null;
    lastError?: string | null;
    incrementAttempts?: boolean;
  },
): void {
  const current = getDeliveryByOrder(db, orderId);
  if (!current) return;
  run(
    db,
    `UPDATE deliveries SET status = ?, dm_message_id = ?, last_error = ?, attempts = ?, updated_at = ? WHERE order_id = ?`,
    patch.status ?? current.status,
    patch.dmMessageId !== undefined ? patch.dmMessageId : current.dm_message_id,
    patch.lastError !== undefined ? patch.lastError : current.last_error,
    current.attempts + (patch.incrementAttempts ? 1 : 0),
    nowIso(),
    orderId,
  );
}
