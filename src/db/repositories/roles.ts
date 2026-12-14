import type { RoleAssignmentRow } from "../../types";
import { nowIso } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export function createRoleAssignment(
  db: DB,
  input: {
    orderId: number;
    guildId: string;
    userId: string;
    roleId: string;
    expiresAt: string | null;
  },
): RoleAssignmentRow {
  run(
    db,
    `INSERT OR IGNORE INTO role_assignments (order_id, guild_id, user_id, role_id, expires_at, removed, created_at)
     VALUES (?, ?, ?, ?, ?, 0, ?)`,
    input.orderId,
    input.guildId,
    input.userId,
    input.roleId,
    input.expiresAt,
    nowIso(),
  );
  return get<RoleAssignmentRow>(
    db,
    "SELECT * FROM role_assignments WHERE order_id = ? ORDER BY id DESC LIMIT 1",
    input.orderId,
  )!;
}

export function getRoleAssignmentByOrder(db: DB, orderId: number): RoleAssignmentRow | undefined {
  return get<RoleAssignmentRow>(
    db,
    "SELECT * FROM role_assignments WHERE order_id = ? ORDER BY id DESC LIMIT 1",
    orderId,
  );
}

export function listExpiredRoleAssignments(db: DB, limit = 100): RoleAssignmentRow[] {
  return all<RoleAssignmentRow>(
    db,
    `SELECT * FROM role_assignments
     WHERE removed = 0 AND expires_at IS NOT NULL AND expires_at <= ?
     ORDER BY expires_at LIMIT ?`,
    nowIso(),
    limit,
  );
}

export function markRoleRemoved(db: DB, id: number): void {
  run(db, "UPDATE role_assignments SET removed = 1 WHERE id = ?", id);
}

/** Pedidos entregues recentemente que tinham cargo configurado mas nao receberam. */
export function listDeliveredOrdersMissingRole(db: DB, days = 7, limit = 20): Array<{ id: number }> {
  const threshold = new Date(Date.now() - days * 86_400_000).toISOString();
  return all<{ id: number }>(
    db,
    `SELECT o.id FROM orders o
     JOIN variants v ON v.id = o.variant_id
     LEFT JOIN role_assignments ra ON ra.order_id = o.id
     WHERE o.status = 'delivered' AND v.role_id IS NOT NULL AND ra.id IS NULL
       AND o.delivered_at IS NOT NULL AND o.delivered_at >= ?
     LIMIT ?`,
    threshold,
    limit,
  );
}
