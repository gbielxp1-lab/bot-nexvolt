import type { UserRow } from "../../types";
import { nowIso } from "../../utils/time";
import { type DB, get, run } from "../index";

export function upsertUser(db: DB, discordId: string, username?: string | null): void {
  const ts = nowIso();
  run(
    db,
    `INSERT INTO users (discord_id, username, first_seen, last_seen) VALUES (?, ?, ?, ?)
     ON CONFLICT(discord_id) DO UPDATE SET username = COALESCE(excluded.username, users.username), last_seen = excluded.last_seen`,
    discordId,
    username ?? null,
    ts,
    ts,
  );
}

export function getUser(db: DB, discordId: string): UserRow | undefined {
  return get<UserRow>(db, "SELECT * FROM users WHERE discord_id = ?", discordId);
}
