import type { SalesStats } from "../../types";
import { type DB, all, get } from "../index";

export function getSalesStats(db: DB, fromIso: string, toIso: string): SalesStats {
  const base = get<{ total: number; paid: number; delivered: number; pending: number; revenue: number }>(
    db,
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN status IN ('paid','delivered','delivery_failed') THEN 1 ELSE 0 END) AS paid,
       SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
       SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
       COALESCE(SUM(CASE WHEN status IN ('paid','delivered','delivery_failed') THEN total_cents ELSE 0 END), 0) AS revenue
     FROM orders WHERE created_at BETWEEN ? AND ?`,
    fromIso,
    toIso,
  );
  const topProducts = all<{ name: string; sold: number; revenue: number }>(
    db,
    `SELECT p.name AS name, COUNT(*) AS sold, COALESCE(SUM(o.total_cents), 0) AS revenue
     FROM orders o
     JOIN variants v ON v.id = o.variant_id
     JOIN products p ON p.id = v.product_id
     WHERE o.status IN ('paid','delivered','delivery_failed') AND o.created_at BETWEEN ? AND ?
     GROUP BY p.id ORDER BY sold DESC LIMIT 5`,
    fromIso,
    toIso,
  ).map((r) => ({ name: r.name, sold: Number(r.sold), revenueCents: Number(r.revenue) }));
  const keysAvailable = Number(
    get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM keys WHERE status = 'available'")?.n ?? 0,
  );
  const keysDelivered = Number(
    get<{ n: number }>(db, "SELECT COUNT(*) AS n FROM keys WHERE status = 'delivered'")?.n ?? 0,
  );
  return {
    totalOrders: Number(base?.total ?? 0),
    paidOrders: Number(base?.paid ?? 0),
    deliveredOrders: Number(base?.delivered ?? 0),
    pendingOrders: Number(base?.pending ?? 0),
    revenueCents: Number(base?.revenue ?? 0),
    topProducts,
    keysAvailable,
    keysDelivered,
  };
}

export function listSalesBetween(
  db: DB,
  fromIso: string,
  toIso: string,
  limit = 20,
): Array<{ public_id: string; product_name: string; duration_label: string; total_cents: number; status: string; created_at: string; user_id: string }> {
  return all(
    db,
    `SELECT o.public_id, p.name AS product_name, v.duration_label, o.total_cents, o.status, o.created_at, o.user_id
     FROM orders o
     JOIN variants v ON v.id = o.variant_id
     JOIN products p ON p.id = v.product_id
     WHERE o.created_at BETWEEN ? AND ?
     ORDER BY o.id DESC LIMIT ?`,
    fromIso,
    toIso,
    limit,
  );
}
