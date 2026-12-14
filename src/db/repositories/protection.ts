import { nowIso } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export type BanStatus = "pending" | "banned" | "failed";
export type CleanupStatus = "pending" | "running" | "completed" | "partial" | "failed";

export interface ProtectionIncidentRow {
  id: number;
  guild_id: string;
  user_id: string;
  user_tag: string | null;
  channel_id: string;
  message_id: string;
  reason: string;
  ban_status: BanStatus;
  ban_error: string | null;
  messages_found: number;
  messages_deleted: number;
  messages_failed: number;
  channels_failed: string;
  cleanup_status: CleanupStatus;
  notice_message_id: string | null;
  notice_channel_id: string | null;
  created_at: string;
  finished_at: string | null;
}

export function createIncident(
  db: DB,
  input: { guildId: string; userId: string; userTag: string | null; channelId: string; messageId: string; reason: string },
): ProtectionIncidentRow {
  const r = run(
    db,
    `INSERT INTO protection_incidents (guild_id, user_id, user_tag, channel_id, message_id, reason, ban_status, cleanup_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 'pending', ?)`,
    input.guildId,
    input.userId,
    input.userTag,
    input.channelId,
    input.messageId,
    input.reason,
    nowIso(),
  );
  return getIncident(db, r.lastInsertRowid)!;
}

export function getIncident(db: DB, id: number): ProtectionIncidentRow | undefined {
  return get<ProtectionIncidentRow>(db, "SELECT * FROM protection_incidents WHERE id = ?", id);
}

export function updateIncidentBan(db: DB, id: number, status: BanStatus, error: string | null): void {
  run(db, "UPDATE protection_incidents SET ban_status = ?, ban_error = ? WHERE id = ?", status, error, id);
}

export function updateIncidentNotice(db: DB, id: number, channelId: string, messageId: string): void {
  run(
    db,
    "UPDATE protection_incidents SET notice_channel_id = ?, notice_message_id = ? WHERE id = ?",
    channelId,
    messageId,
    id,
  );
}

export function updateIncidentCleanup(
  db: DB,
  id: number,
  input: {
    found: number;
    deleted: number;
    failed: number;
    channelsFailed: string[];
    status: CleanupStatus;
  },
): void {
  run(
    db,
    `UPDATE protection_incidents SET messages_found = ?, messages_deleted = ?, messages_failed = ?, channels_failed = ?, cleanup_status = ?, finished_at = ? WHERE id = ?`,
    input.found,
    input.deleted,
    input.failed,
    JSON.stringify(input.channelsFailed.slice(0, 50)),
    input.status,
    input.status === "completed" || input.status === "partial" || input.status === "failed" ? nowIso() : null,
    id,
  );
}

export function hasRecentIncident(db: DB, guildId: string, userId: string, sinceIso: string): boolean {
  return Boolean(
    get(db, "SELECT 1 FROM protection_incidents WHERE guild_id = ? AND user_id = ? AND created_at >= ? LIMIT 1", guildId, userId, sinceIso),
  );
}

export function hasMessageIncident(db: DB, messageId: string): boolean {
  return Boolean(get(db, "SELECT 1 FROM protection_incidents WHERE message_id = ? LIMIT 1", messageId));
}

export function listIncidents(db: DB, limit = 25): ProtectionIncidentRow[] {
  return all<ProtectionIncidentRow>(db, "SELECT * FROM protection_incidents ORDER BY id DESC LIMIT ?", limit);
}

export function listBannedUsers(db: DB, limit = 25): ProtectionIncidentRow[] {
  return all<ProtectionIncidentRow>(
    db,
    `SELECT * FROM protection_incidents WHERE ban_status = 'banned'
     GROUP BY user_id ORDER BY id DESC LIMIT ?`,
    limit,
  );
}

export function listFailedIncidents(db: DB, limit = 25): ProtectionIncidentRow[] {
  return all<ProtectionIncidentRow>(
    db,
    `SELECT * FROM protection_incidents
     WHERE ban_status = 'failed' OR cleanup_status IN ('partial','failed')
     ORDER BY id DESC LIMIT ?`,
    limit,
  );
}

export function getProtectionStats(db: DB): {
  total: number;
  banned: number;
  banFailed: number;
  cleanupPartial: number;
} {
  const row = get<{ total: number; banned: number; banFailed: number; cleanupPartial: number }>(
    db,
    `SELECT
       COUNT(*) AS total,
       COALESCE(SUM(CASE WHEN ban_status = 'banned' THEN 1 ELSE 0 END), 0) AS banned,
       COALESCE(SUM(CASE WHEN ban_status = 'failed' THEN 1 ELSE 0 END), 0) AS banFailed,
       COALESCE(SUM(CASE WHEN cleanup_status IN ('partial','failed') THEN 1 ELSE 0 END), 0) AS cleanupPartial
     FROM protection_incidents`,
  );
  return {
    total: Number(row?.total ?? 0),
    banned: Number(row?.banned ?? 0),
    banFailed: Number(row?.banFailed ?? 0),
    cleanupPartial: Number(row?.cleanupPartial ?? 0),
  };
}

// ---------------------------- castigo por link ----------------------------

export interface LinkGuardRow {
  id: number;
  guild_id: string;
  user_id: string;
  channel_id: string;
  message_id: string;
  timeout_minutes: number;
  status: "applied" | "failed";
  error: string | null;
  created_at: string;
}

export function recordLinkGuardAction(
  db: DB,
  input: {
    guildId: string;
    userId: string;
    channelId: string;
    messageId: string;
    timeoutMinutes: number;
    status: "applied" | "failed";
    error: string | null;
  },
): void {
  run(
    db,
    `INSERT OR IGNORE INTO link_guard_actions (guild_id, user_id, channel_id, message_id, timeout_minutes, status, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    input.guildId,
    input.userId,
    input.channelId,
    input.messageId,
    input.timeoutMinutes,
    input.status,
    input.error,
    nowIso(),
  );
}

export function hasLinkGuardMessage(db: DB, messageId: string): boolean {
  return Boolean(get(db, "SELECT 1 FROM link_guard_actions WHERE message_id = ? LIMIT 1", messageId));
}

export function listLinkGuardActions(db: DB, limit = 25): LinkGuardRow[] {
  return all<LinkGuardRow>(db, "SELECT * FROM link_guard_actions ORDER BY id DESC LIMIT ?", limit);
}

export function getLinkGuardStats(db: DB): { applied: number; failed: number } {
  const row = get<{ applied: number; failed: number }>(
    db,
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'applied' THEN 1 ELSE 0 END), 0) AS applied,
       COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
     FROM link_guard_actions`,
  );
  return { applied: Number(row?.applied ?? 0), failed: Number(row?.failed ?? 0) };
}
