import { nowIso } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export interface CustomMessageRow {
  id: number;
  name: string;
  title: string | null;
  description: string;
  color: string | null;
  image_url: string | null;
  thumbnail_url: string | null;
  footer: string | null;
  buttons_json: string;
  target_channel_id: string | null;
  published_channel_id: string | null;
  message_id: string | null;
  auto_sync: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CustomMessageInput {
  name: string;
  title?: string | null;
  description?: string;
  color?: string | null;
  imageUrl?: string | null;
  thumbnailUrl?: string | null;
  footer?: string | null;
  buttonsJson?: string;
  targetChannelId?: string | null;
  autoSync?: boolean;
}

export function createCustomMessage(db: DB, input: CustomMessageInput): CustomMessageRow {
  const ts = nowIso();
  const r = run(
    db,
    `INSERT INTO custom_messages (name, title, description, color, image_url, thumbnail_url, footer, buttons_json, target_channel_id, auto_sync, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.name.trim(),
    input.title?.trim() || null,
    input.description ?? "",
    input.color?.trim() || null,
    input.imageUrl?.trim() || null,
    input.thumbnailUrl?.trim() || null,
    input.footer?.trim() || null,
    input.buttonsJson ?? "[]",
    input.targetChannelId?.trim() || null,
    input.autoSync ? 1 : 0,
    ts,
    ts,
  );
  return getCustomMessage(db, r.lastInsertRowid)!;
}

export function getCustomMessage(db: DB, id: number): CustomMessageRow | undefined {
  return get<CustomMessageRow>(db, "SELECT * FROM custom_messages WHERE id = ?", id);
}

export function getCustomMessageByName(db: DB, name: string): CustomMessageRow | undefined {
  return get<CustomMessageRow>(db, "SELECT * FROM custom_messages WHERE name = ?", name);
}

export function listCustomMessages(db: DB): CustomMessageRow[] {
  return all<CustomMessageRow>(db, "SELECT * FROM custom_messages ORDER BY id");
}

export interface CustomMessagePatch {
  title?: string | null;
  description?: string;
  color?: string | null;
  imageUrl?: string | null;
  thumbnailUrl?: string | null;
  footer?: string | null;
  buttonsJson?: string;
  targetChannelId?: string | null;
  autoSync?: boolean;
}

export function updateCustomMessage(
  db: DB,
  id: number,
  patch: CustomMessagePatch,
): CustomMessageRow | undefined {
  const current = getCustomMessage(db, id);
  if (!current) return undefined;
  run(
    db,
    `UPDATE custom_messages SET title=?, description=?, color=?, image_url=?, thumbnail_url=?, footer=?, buttons_json=?, target_channel_id=?, auto_sync=?, updated_at=? WHERE id=?`,
    patch.title !== undefined ? patch.title : current.title,
    patch.description !== undefined ? patch.description : current.description,
    patch.color !== undefined ? patch.color : current.color,
    patch.imageUrl !== undefined ? patch.imageUrl : current.image_url,
    patch.thumbnailUrl !== undefined ? patch.thumbnailUrl : current.thumbnail_url,
    patch.footer !== undefined ? patch.footer : current.footer,
    patch.buttonsJson !== undefined ? patch.buttonsJson : current.buttons_json,
    patch.targetChannelId !== undefined ? patch.targetChannelId : current.target_channel_id,
    patch.autoSync !== undefined ? (patch.autoSync ? 1 : 0) : current.auto_sync,
    nowIso(),
    id,
  );
  return getCustomMessage(db, id);
}

export function setCustomMessagePublished(
  db: DB,
  id: number,
  messageId: string,
  channelId: string,
): void {
  const ts = nowIso();
  run(
    db,
    "UPDATE custom_messages SET message_id=?, published_channel_id=?, published_at=?, updated_at=? WHERE id=?",
    messageId,
    channelId,
    ts,
    ts,
    id,
  );
}

export function clearCustomMessagePublished(db: DB, id: number): void {
  run(
    db,
    "UPDATE custom_messages SET message_id=NULL, published_channel_id=NULL, published_at=NULL, updated_at=? WHERE id=?",
    nowIso(),
    id,
  );
}

export function deleteCustomMessage(db: DB, id: number): boolean {
  return run(db, "DELETE FROM custom_messages WHERE id = ?", id).changes > 0;
}
