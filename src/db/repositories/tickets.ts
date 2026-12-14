import { nowIso } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export type TicketStatus = "open" | "closed" | "deleted";
export type BoosterStatus = "requested" | "approved" | "denied" | "delivered" | "failed";

export interface TicketRow {
  id: number;
  number: number;
  guild_id: string;
  channel_id: string;
  user_id: string;
  category: string;
  status: TicketStatus;
  claimed_by: string | null;
  claimed_at: string | null;
  control_message_id: string | null;
  transcript: string | null;
  closed_by: string | null;
  close_reason: string | null;
  created_at: string;
  closed_at: string | null;
  delete_at: string | null;
}

export interface BoosterRedemptionRow {
  id: number;
  guild_id: string;
  user_id: string;
  ticket_id: number | null;
  status: BoosterStatus;
  variant_id: number | null;
  key_id: number | null;
  approved_by: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

// ---------------------------- tickets ----------------------------

export function createTicket(
  db: DB,
  input: { guildId: string; channelId: string; userId: string; category: string },
): TicketRow {
  const ts = nowIso();
  const next =
    Number(
      get<{ n: number }>(
        db,
        "SELECT COALESCE(MAX(number), 0) + 1 AS n FROM tickets WHERE guild_id = ?",
        input.guildId,
      )?.n ?? 1,
    );
  const r = run(
    db,
    `INSERT INTO tickets (number, guild_id, channel_id, user_id, category, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?)`,
    next,
    input.guildId,
    input.channelId,
    input.userId,
    input.category,
    ts,
  );
  return getTicket(db, r.lastInsertRowid)!;
}

export function getTicket(db: DB, id: number): TicketRow | undefined {
  return get<TicketRow>(db, "SELECT * FROM tickets WHERE id = ?", id);
}

export function getTicketByChannel(db: DB, channelId: string): TicketRow | undefined {
  return get<TicketRow>(db, "SELECT * FROM tickets WHERE channel_id = ?", channelId);
}

export function countOpenTicketsForUser(db: DB, guildId: string, userId: string): number {
  return Number(
    get<{ n: number }>(
      db,
      "SELECT COUNT(*) AS n FROM tickets WHERE guild_id = ? AND user_id = ? AND status = 'open'",
      guildId,
      userId,
    )?.n ?? 0,
  );
}

export function setTicketControlMessage(db: DB, id: number, messageId: string | null): void {
  run(db, "UPDATE tickets SET control_message_id = ? WHERE id = ?", messageId, id);
}

export function setTicketChannel(db: DB, id: number, channelId: string): void {
  run(db, "UPDATE tickets SET channel_id = ? WHERE id = ?", channelId, id);
}

export function claimTicket(db: DB, id: number, userId: string): boolean {
  return (
    run(
      db,
      "UPDATE tickets SET claimed_by = ?, claimed_at = ? WHERE id = ? AND status = 'open' AND (claimed_by IS NULL OR claimed_by = ?)",
      userId,
      nowIso(),
      id,
      userId,
    ).changes === 1
  );
}

export function reassignTicket(db: DB, id: number, userId: string): void {
  run(db, "UPDATE tickets SET claimed_by = ?, claimed_at = ? WHERE id = ?", userId, nowIso(), id);
}

export function closeTicketRow(
  db: DB,
  id: number,
  input: { closedBy: string; reason: string; transcript: string; deleteAt: string | null },
): void {
  run(
    db,
    `UPDATE tickets SET status = 'closed', closed_by = ?, close_reason = ?, transcript = ?, closed_at = ?, delete_at = ? WHERE id = ? AND status = 'open'`,
    input.closedBy,
    input.reason,
    input.transcript,
    nowIso(),
    input.deleteAt,
    id,
  );
}

export function reopenTicketRow(db: DB, id: number): boolean {
  return (
    run(
      db,
      "UPDATE tickets SET status = 'open', closed_at = NULL, closed_by = NULL, close_reason = NULL, delete_at = NULL WHERE id = ? AND status = 'closed'",
      id,
    ).changes === 1
  );
}

export function markTicketDeleted(db: DB, id: number): void {
  run(db, "UPDATE tickets SET status = 'deleted' WHERE id = ?", id);
}

export function listOpenTickets(db: DB, limit = 25): TicketRow[] {
  return all<TicketRow>(db, "SELECT * FROM tickets WHERE status = 'open' ORDER BY id DESC LIMIT ?", limit);
}

export function listTicketHistory(db: DB, limit = 25): TicketRow[] {
  return all<TicketRow>(db, "SELECT * FROM tickets WHERE status IN ('closed','deleted') ORDER BY id DESC LIMIT ?", limit);
}

export function listTicketsDueForDeletion(db: DB, limit = 25): TicketRow[] {
  return all<TicketRow>(
    db,
    "SELECT * FROM tickets WHERE status = 'closed' AND delete_at IS NOT NULL AND delete_at <= ? ORDER BY delete_at LIMIT ?",
    nowIso(),
    limit,
  );
}

// ---------------------------- participantes ----------------------------

export function addParticipant(db: DB, ticketId: number, userId: string, addedBy: string): void {
  run(
    db,
    "INSERT OR IGNORE INTO ticket_participants (ticket_id, user_id, added_by, added_at) VALUES (?, ?, ?, ?)",
    ticketId,
    userId,
    addedBy,
    nowIso(),
  );
}

export function removeParticipant(db: DB, ticketId: number, userId: string): boolean {
  return run(db, "DELETE FROM ticket_participants WHERE ticket_id = ? AND user_id = ?", ticketId, userId).changes > 0;
}

export function listParticipants(db: DB, ticketId: number): string[] {
  return all<{ user_id: string }>(
    db,
    "SELECT user_id FROM ticket_participants WHERE ticket_id = ? ORDER BY id",
    ticketId,
  ).map((r) => r.user_id);
}

// ---------------------------- histórico da equipe ----------------------------

export function addStaffAction(db: DB, ticketId: number, userId: string, action: string): void {
  run(
    db,
    "INSERT INTO ticket_staff_history (ticket_id, user_id, action, created_at) VALUES (?, ?, ?, ?)",
    ticketId,
    userId,
    action,
    nowIso(),
  );
}

export function listStaffActions(db: DB, ticketId: number): Array<{ user_id: string; action: string; created_at: string }> {
  return all(db, "SELECT user_id, action, created_at FROM ticket_staff_history WHERE ticket_id = ? ORDER BY id", ticketId);
}

// ---------------------------- booster ----------------------------

export function createBoosterRedemption(
  db: DB,
  input: { guildId: string; userId: string; ticketId: number; variantId: number },
): BoosterRedemptionRow {
  const ts = nowIso();
  const r = run(
    db,
    `INSERT INTO booster_redemptions (guild_id, user_id, ticket_id, status, variant_id, created_at, updated_at)
     VALUES (?, ?, ?, 'requested', ?, ?, ?)`,
    input.guildId,
    input.userId,
    input.ticketId,
    input.variantId,
    ts,
    ts,
  );
  return getBoosterRedemption(db, r.lastInsertRowid)!;
}

export function getBoosterRedemption(db: DB, id: number): BoosterRedemptionRow | undefined {
  return get<BoosterRedemptionRow>(db, "SELECT * FROM booster_redemptions WHERE id = ?", id);
}

export function getActiveBoosterRedemption(db: DB, guildId: string, userId: string): BoosterRedemptionRow | undefined {
  return get<BoosterRedemptionRow>(
    db,
    `SELECT * FROM booster_redemptions
     WHERE guild_id = ? AND user_id = ? AND status IN ('requested','approved','delivered')
     ORDER BY id DESC LIMIT 1`,
    guildId,
    userId,
  );
}

export function updateBoosterRedemption(
  db: DB,
  id: number,
  patch: { status: BoosterStatus; keyId?: number | null; approvedBy?: string | null; error?: string | null },
): void {
  run(
    db,
    "UPDATE booster_redemptions SET status = ?, key_id = COALESCE(?, key_id), approved_by = COALESCE(?, approved_by), error = ?, updated_at = ? WHERE id = ?",
    patch.status,
    patch.keyId ?? null,
    patch.approvedBy ?? null,
    patch.error ?? null,
    nowIso(),
    id,
  );
}

export function listBoosterRedemptions(db: DB, limit = 25): BoosterRedemptionRow[] {
  return all<BoosterRedemptionRow>(db, "SELECT * FROM booster_redemptions ORDER BY id DESC LIMIT ?", limit);
}
