import type { ProductRow, VariantRow, VariantWithProduct } from "../../types";
import { nowIso } from "../../utils/time";
import { type DB, all, get, run } from "../index";

export interface ProductInput {
  name: string;
  description?: string;
  category?: string;
  imageUrl?: string | null;
  active?: boolean;
  sortOrder?: number;
}

export interface VariantInput {
  productId: number;
  durationLabel: string;
  durationDays?: number | null;
  priceCents: number;
  roleId?: string | null;
  roleExpiresDays?: number | null;
  active?: boolean;
}

const PRODUCT_COLUMNS = "id, name, description, category, image_url, active, sort_order, created_at, updated_at";

export function createProduct(db: DB, input: ProductInput): ProductRow {
  const ts = nowIso();
  const r = run(
    db,
    `INSERT INTO products (name, description, category, image_url, active, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    input.name.trim(),
    input.description?.trim() ?? "",
    input.category?.trim() || "Geral",
    input.imageUrl?.trim() || null,
    input.active === false ? 0 : 1,
    input.sortOrder ?? 0,
    ts,
    ts,
  );
  return getProduct(db, r.lastInsertRowid)!;
}

export function getProduct(db: DB, id: number): ProductRow | undefined {
  return get<ProductRow>(db, `SELECT ${PRODUCT_COLUMNS} FROM products WHERE id = ?`, id);
}

export function getProductByName(db: DB, name: string): ProductRow | undefined {
  return get<ProductRow>(db, `SELECT ${PRODUCT_COLUMNS} FROM products WHERE name = ?`, name);
}

export function listProducts(db: DB, includeInactive = false): ProductRow[] {
  return all<ProductRow>(
    db,
    `SELECT ${PRODUCT_COLUMNS} FROM products ${includeInactive ? "" : "WHERE active = 1"} ORDER BY sort_order, name`,
  );
}

export function listCategories(db: DB): string[] {
  return all<{ category: string }>(
    db,
    "SELECT DISTINCT category FROM products WHERE active = 1 ORDER BY category",
  ).map((r) => r.category);
}

export function updateProduct(
  db: DB,
  id: number,
  input: Partial<ProductInput>,
): ProductRow | undefined {
  const current = getProduct(db, id);
  if (!current) return undefined;
  const next = {
    name: input.name?.trim() ?? current.name,
    description: input.description !== undefined ? input.description.trim() : current.description,
    category: input.category?.trim() || current.category,
    imageUrl: input.imageUrl !== undefined ? input.imageUrl?.trim() || null : current.image_url,
    active: input.active !== undefined ? (input.active ? 1 : 0) : current.active,
    sortOrder: input.sortOrder ?? current.sort_order,
  };
  run(
    db,
    `UPDATE products SET name=?, description=?, category=?, image_url=?, active=?, sort_order=?, updated_at=? WHERE id=?`,
    next.name,
    next.description,
    next.category,
    next.imageUrl,
    next.active,
    next.sortOrder,
    nowIso(),
    id,
  );
  return getProduct(db, id);
}

export function deleteProduct(db: DB, id: number): boolean {
  return run(db, "DELETE FROM products WHERE id = ?", id).changes > 0;
}

export function createVariant(db: DB, input: VariantInput): VariantRow {
  const ts = nowIso();
  const r = run(
    db,
    `INSERT INTO variants (product_id, duration_label, duration_days, price_cents, role_id, role_expires_days, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.productId,
    input.durationLabel.trim(),
    input.durationDays ?? null,
    input.priceCents,
    input.roleId?.trim() || null,
    input.roleExpiresDays ?? null,
    input.active === false ? 0 : 1,
    ts,
    ts,
  );
  return getVariant(db, r.lastInsertRowid)!;
}

export function getVariant(db: DB, id: number): VariantRow | undefined {
  return get<VariantRow>(db, "SELECT * FROM variants WHERE id = ?", id);
}

const VARIANT_WITH_PRODUCT_SQL = `
SELECT v.*, p.name AS product_name, p.description AS product_description, p.image_url AS product_image_url,
  (SELECT COUNT(*) FROM keys k WHERE k.variant_id = v.id AND k.status = 'available') AS available_keys
FROM variants v
JOIN products p ON p.id = v.product_id
`;

export function getVariantWithProduct(db: DB, id: number): VariantWithProduct | undefined {
  return get<VariantWithProduct>(db, `${VARIANT_WITH_PRODUCT_SQL} WHERE v.id = ?`, id);
}

export function listVariantsByProduct(db: DB, productId: number): VariantWithProduct[] {
  return all<VariantWithProduct>(
    db,
    `${VARIANT_WITH_PRODUCT_SQL} WHERE v.product_id = ? ORDER BY v.price_cents, v.duration_label`,
    productId,
  );
}

export function listAllVariants(db: DB, includeInactive = false): VariantWithProduct[] {
  return all<VariantWithProduct>(
    db,
    `${VARIANT_WITH_PRODUCT_SQL} ${includeInactive ? "" : "WHERE v.active = 1 AND p.active = 1"} ORDER BY p.name, v.price_cents`,
  );
}

export function updateVariant(
  db: DB,
  id: number,
  input: Partial<Omit<VariantInput, "productId">>,
): VariantRow | undefined {
  const current = getVariant(db, id);
  if (!current) return undefined;
  const next = {
    durationLabel: input.durationLabel?.trim() ?? current.duration_label,
    durationDays: input.durationDays !== undefined ? input.durationDays : current.duration_days,
    priceCents: input.priceCents ?? current.price_cents,
    roleId: input.roleId !== undefined ? input.roleId?.trim() || null : current.role_id,
    roleExpiresDays:
      input.roleExpiresDays !== undefined ? input.roleExpiresDays : current.role_expires_days,
    active: input.active !== undefined ? (input.active ? 1 : 0) : current.active,
  };
  run(
    db,
    `UPDATE variants SET duration_label=?, duration_days=?, price_cents=?, role_id=?, role_expires_days=?, active=?, updated_at=? WHERE id=?`,
    next.durationLabel,
    next.durationDays,
    next.priceCents,
    next.roleId,
    next.roleExpiresDays,
    next.active,
    nowIso(),
    id,
  );
  return getVariant(db, id);
}

export function deleteVariant(db: DB, id: number): boolean {
  return run(db, "DELETE FROM variants WHERE id = ?", id).changes > 0;
}
