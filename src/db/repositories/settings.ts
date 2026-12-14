import { nowIso } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export function getSetting(db: DB, key: string): string | undefined {
  const row = get<{ value: string }>(db, "SELECT value FROM settings WHERE key = ?", key);
  return row?.value;
}

export function getSettingBool(db: DB, key: string, fallback = false): boolean {
  const v = getSetting(db, key);
  if (v === undefined) return fallback;
  return v === "1" || v.toLowerCase() === "true";
}

export function getSettingNumber(db: DB, key: string, fallback: number): number {
  const v = getSetting(db, key);
  const n = v !== undefined ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

export function setSetting(db: DB, key: string, value: string): void {
  run(
    db,
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    key,
    value,
    nowIso(),
  );
}

export function getAllSettings(db: DB): Record<string, string> {
  const rows = all<{ key: string; value: string }>(db, "SELECT key, value FROM settings ORDER BY key");
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}
