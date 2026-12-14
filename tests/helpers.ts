import { openDatabase, type DB } from "../src/db/index";
import { migrate } from "../src/db/migrations";
import { createProduct, createVariant } from "../src/db/repositories/products";

export function makeDb(): DB {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

export function seedVariant(db: DB, priceCents = 1990): { productId: number; variantId: number } {
  const product = createProduct(db, { name: `Painel ${Math.random().toString(36).slice(2, 8)}`, description: "Teste" });
  const variant = createVariant(db, {
    productId: product.id,
    durationLabel: "1 mes",
    durationDays: 30,
    priceCents,
  });
  return { productId: product.id, variantId: variant.id };
}
