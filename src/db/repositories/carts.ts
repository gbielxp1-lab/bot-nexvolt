import { nowIso } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export type CartStatus = "open" | "completed" | "cancelled" | "closed";

export interface CartRow {
  id: number;
  guild_id: string;
  channel_id: string;
  user_id: string;
  order_id: number | null;
  checkout_message_id: string | null;
  status: CartStatus;
  created_at: string;
  closed_at: string | null;
  delete_at: string | null;
  deleted_at: string | null;
}

export function createCart(db: DB, guildId: string, channelId: string, userId: string): CartRow {
  const r = run(
    db,
    "INSERT INTO carts (guild_id, channel_id, user_id, status, created_at) VALUES (?, ?, ?, 'open', ?)",
    guildId,
    channelId,
    userId,
    nowIso(),
  );
  return getCartById(db, r.lastInsertRowid)!;
}

export function getCartById(db: DB, id: number): CartRow | undefined {
  return get<CartRow>(db, "SELECT * FROM carts WHERE id = ?", id);
}

export function getCartByChannel(db: DB, channelId: string): CartRow | undefined {
  return get<CartRow>(db, "SELECT * FROM carts WHERE channel_id = ?", channelId);
}

export function getOpenCartByOrder(db: DB, orderId: number): CartRow | undefined {
  return get<CartRow>(
    db,
    "SELECT * FROM carts WHERE order_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",
    orderId,
  );
}

export function findOpenCartForUser(db: DB, guildId: string, userId: string): CartRow | undefined {
  return get<CartRow>(
    db,
    "SELECT * FROM carts WHERE guild_id = ? AND user_id = ? AND status = 'open' AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",
    guildId,
    userId,
  );
}

export function setCartOrder(db: DB, cartId: number, orderId: number): void {
  run(db, "UPDATE carts SET order_id = ? WHERE id = ?", orderId, cartId);
}

export function setCartCheckoutMessage(db: DB, cartId: number, messageId: string | null): void {
  run(db, "UPDATE carts SET checkout_message_id = ? WHERE id = ?", messageId, cartId);
}

export function closeCart(db: DB, cartId: number, status: Exclude<CartStatus, "open">, deleteAt: string | null): void {
  run(
    db,
    "UPDATE carts SET status = ?, closed_at = ?, delete_at = ? WHERE id = ? AND status = 'open'",
    status,
    nowIso(),
    deleteAt,
    cartId,
  );
}

export function markCartDeleted(db: DB, cartId: number): void {
  run(db, "UPDATE carts SET deleted_at = ? WHERE id = ?", nowIso(), cartId);
}

export function listCartsDueForDeletion(db: DB, limit = 25): CartRow[] {
  return all<CartRow>(
    db,
    `SELECT * FROM carts
     WHERE status IN ('completed','cancelled','closed') AND deleted_at IS NULL
       AND delete_at IS NOT NULL AND delete_at <= ?
     ORDER BY delete_at LIMIT ?`,
    nowIso(),
    limit,
  );
}

export function listActiveCarts(db: DB, limit = 25): CartRow[] {
  return all<CartRow>(
    db,
    "SELECT * FROM carts WHERE status = 'open' AND deleted_at IS NULL ORDER BY id DESC LIMIT ?",
    limit,
  );
}

export function listOpenCartsWithOrders(
  db: DB,
  limit = 100,
): Array<CartRow & { order_status: string | null }> {
  return all<CartRow & { order_status: string | null }>(
    db,
    `SELECT c.*, o.status AS order_status
     FROM carts c LEFT JOIN orders o ON o.id = c.order_id
     WHERE c.status = 'open' AND c.deleted_at IS NULL
     ORDER BY c.id LIMIT ?`,
    limit,
  );
}

export function listCartHistory(db: DB, limit = 25): CartRow[] {
  return all<CartRow>(
    db,
    "SELECT * FROM carts WHERE status <> 'open' OR deleted_at IS NOT NULL ORDER BY id DESC LIMIT ?",
    limit,
  );
}

export function countCarts(db: DB): { open: number; pendingDelete: number; deleted: number } {
  const row = get<{ open: number; pendingDelete: number; deleted: number }>(
    db,
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'open' AND deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS open,
       COALESCE(SUM(CASE WHEN status <> 'open' AND deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS pendingDelete,
       COALESCE(SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS deleted
     FROM carts`,
  );
  return {
    open: Number(row?.open ?? 0),
    pendingDelete: Number(row?.pendingDelete ?? 0),
    deleted: Number(row?.deleted ?? 0),
  };
}
