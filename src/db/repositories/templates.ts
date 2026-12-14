import type { MessageTemplateRow } from "../../types";
import { nowIso } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export interface TemplateUpdate {
  title?: string | null;
  description?: string;
  color?: string | null;
  imageUrl?: string | null;
  thumbnailUrl?: string | null;
  footer?: string | null;
}

export function getTemplate(db: DB, key: string): MessageTemplateRow | undefined {
  return get<MessageTemplateRow>(db, "SELECT * FROM message_templates WHERE key = ?", key);
}

export function listTemplates(db: DB): MessageTemplateRow[] {
  return all<MessageTemplateRow>(db, "SELECT * FROM message_templates ORDER BY key");
}

export function updateTemplate(db: DB, key: string, patch: TemplateUpdate): MessageTemplateRow | undefined {
  const current = getTemplate(db, key);
  if (!current) return undefined;
  run(
    db,
    `UPDATE message_templates SET title=?, description=?, color=?, image_url=?, thumbnail_url=?, footer=?, updated_at=? WHERE key=?`,
    patch.title !== undefined ? patch.title : current.title,
    patch.description !== undefined ? patch.description : current.description,
    patch.color !== undefined ? patch.color : current.color,
    patch.imageUrl !== undefined ? patch.imageUrl : current.image_url,
    patch.thumbnailUrl !== undefined ? patch.thumbnailUrl : current.thumbnail_url,
    patch.footer !== undefined ? patch.footer : current.footer,
    nowIso(),
    key,
  );
  return getTemplate(db, key);
}
