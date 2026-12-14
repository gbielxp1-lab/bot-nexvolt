import type { KeyRow, StockSummary } from "../../types";
import { nowIso } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export interface AddKeysResult {
  added: number;
  duplicates: string[];
}

/** Insere keys em lote. Keys duplicadas (no lote ou ja existentes) sao ignoradas e reportadas. */
export function addKeys(
  db: DB,
  variantId: number,
  keys: string[],
  addedBy: string,
): AddKeysResult {
  const cleaned = keys.map((k) => k.trim()).filter(Boolean);
  const unique: string[] = [];
  const duplicates: string[] = [];
  const seen = new Set<string>();
  for (const key of cleaned) {
    if (seen.has(key)) {
      duplicates.push(key);
      continue;
    }
    seen.add(key);
    unique.push(key);
  }
  let added = 0;
  const ts = nowIso();
  for (const key of unique) {
    const r = run(
      db,
      "INSERT OR IGNORE INTO keys (variant_id, key_value, status, added_by, created_at) VALUES (?, ?, 'available', ?, ?)",
      variantId,
      key,
      addedBy,
      ts,
    );
    if (r.changes === 1) added++;
    else duplicates.push(key);
  }
  return { added, duplicates };
}

export function getKey(db: DB, id: number): KeyRow | undefined {
  return get<KeyRow>(db, "SELECT * FROM keys WHERE id = ?", id);
}

export function getKeyByOrder(db: DB, orderId: number): KeyRow | undefined {
  return get<KeyRow>(db, "SELECT * FROM keys WHERE order_id = ? ORDER BY id LIMIT 1", orderId);
}

export function countKeys(
  db: DB,
  variantId: number,
): { available: number; reserved: number; delivered: number } {
  const rows = all<{ status: string; total: number }>(
    db,
    "SELECT status, COUNT(*) AS total FROM keys WHERE variant_id = ? GROUP BY status",
    variantId,
  );
  const map = { available: 0, reserved: 0, delivered: 0 } as Record<string, number>;
  for (const r of rows) map[r.status] = Number(r.total);
  return {
    available: map.available ?? 0,
    reserved: map.reserved ?? 0,
    delivered: map.delivered ?? 0,
  };
}

/**
 * Reserva atomicamente a proxima key disponivel da variacao para o pedido.
 * Deve ser chamada DENTRO de uma transacao (BEGIN IMMEDIATE).
 * Retorna null se nao houver estoque.
 */
export function reserveNextKey(db: DB, variantId: number, orderId: number | null): KeyRow | null {
  const candidate = get<{ id: number }>(
    db,
    "SELECT id FROM keys WHERE variant_id = ? AND status = 'available' ORDER BY id LIMIT 1",
    variantId,
  );
  if (!candidate) return null;
  const ts = nowIso();
  const r = run(
    db,
    "UPDATE keys SET status = 'reserved', order_id = ?, reserved_at = ? WHERE id = ? AND status = 'available'",
    orderId,
    ts,
    candidate.id,
  );
  if (r.changes !== 1) return null;
  return getKey(db, candidate.id) ?? null;
}

export function markKeyDelivered(db: DB, keyId: number): void {
  run(
    db,
    "UPDATE keys SET status = 'delivered', delivered_at = ? WHERE id = ? AND status = 'reserved'",
    nowIso(),
    keyId,
  );
}

/** Devolve ao estoque uma key reservada (ex.: falha ao entregar um beneficio). */
export function releaseKey(db: DB, keyId: number): void {
  run(
    db,
    "UPDATE keys SET status = 'available', order_id = NULL, reserved_at = NULL WHERE id = ? AND status = 'reserved'",
    keyId,
  );
}

export function listStockSummary(db: DB): StockSummary[] {
  return all<StockSummary>(
    db,
    `SELECT v.id AS variant_id, p.name AS product_name, v.duration_label, v.price_cents,
       COALESCE(SUM(CASE WHEN k.status = 'available' THEN 1 ELSE 0 END), 0) AS available,
       COALESCE(SUM(CASE WHEN k.status = 'reserved' THEN 1 ELSE 0 END), 0) AS reserved,
       COALESCE(SUM(CASE WHEN k.status = 'delivered' THEN 1 ELSE 0 END), 0) AS delivered
     FROM variants v
     JOIN products p ON p.id = v.product_id
     LEFT JOIN keys k ON k.variant_id = v.id
     WHERE v.active = 1 AND p.active = 1
     GROUP BY v.id
     ORDER BY p.name, v.price_cents`,
  );
}
