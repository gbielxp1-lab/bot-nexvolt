import { nowIso } from "../../utils/time";
import { type DB, get, run } from "../index";

export interface WelcomeMessageRow {
  id: number;
  guild_id: string;
  user_id: string;
  channel_id: string;
  message_id: string;
  created_at: string;
  deleted_at: string | null;
}

export function recordWelcomeMessage(
  db: DB,
  guildId: string,
  userId: string,
  channelId: string,
  messageId: string,
): number {
  return run(
    db,
    "INSERT INTO welcome_messages (guild_id, user_id, channel_id, message_id, created_at) VALUES (?, ?, ?, ?, ?)",
    guildId,
    userId,
    channelId,
    messageId,
    nowIso(),
  ).lastInsertRowid;
}

export function getPendingWelcomeMessage(
  db: DB,
  guildId: string,
  userId: string,
): WelcomeMessageRow | undefined {
  return get<WelcomeMessageRow>(
    db,
    "SELECT * FROM welcome_messages WHERE guild_id = ? AND user_id = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",
    guildId,
    userId,
  );
}

export function markWelcomeDeleted(db: DB, id: number): void {
  run(db, "UPDATE welcome_messages SET deleted_at = ? WHERE id = ?", nowIso(), id);
}
