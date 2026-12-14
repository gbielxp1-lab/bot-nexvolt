import type { AdminLogRow } from "../../types";
import { nowIso } from "../../utils/time";
import { type DB, all, run } from "../index";

export function addAdminLog(db: DB, actorId: string, action: string, details: string): void {
  run(
    db,
    "INSERT INTO admin_logs (actor_id, action, details, created_at) VALUES (?, ?, ?, ?)",
    actorId,
    action,
    details,
    nowIso(),
  );
}

export function listAdminLogs(db: DB, limit = 50): AdminLogRow[] {
  return all<AdminLogRow>(
    db,
    "SELECT * FROM admin_logs ORDER BY id DESC LIMIT ?",
    limit,
  );
}
