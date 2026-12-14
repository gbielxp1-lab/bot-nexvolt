import { describe, expect, it } from "vitest";
import { makeDb } from "./helpers";
import { migrate } from "../src/db/migrations";
import { createProduct, createVariant, deleteProduct, getProduct, listProducts, updateProduct, updateVariant, getVariant } from "../src/db/repositories/products";
import { createOrder } from "../src/db/repositories/orders";
import { getSetting, setSetting } from "../src/db/repositories/settings";
import { getTemplate } from "../src/db/repositories/templates";

describe("banco de dados e migracoes", () => {
  it("aplica o schema e popula configuracoes/templates padrao", () => {
    const db = makeDb();
    expect(getSetting(db, "sales_paused")).toBe("0");
    expect(getTemplate(db, "pix_payment")?.description).toContain("{pix}");
    expect(getTemplate(db, "delivery_success")?.description).toContain("{key}");
  });

  it("e idempotente ao migrar duas vezes", () => {
    const db = makeDb();
    // migrate novamente nao deve falhar
    expect(() => migrate(db)).not.toThrow();
  });

  it("gerencia produtos e variacoes", () => {
    const db = makeDb();
    const p = createProduct(db, { name: "Painel A", description: "Otimizacao", category: "Paineis" });
    expect(p.id).toBeGreaterThan(0);
    expect(listProducts(db)).toHaveLength(1);

    const v = createVariant(db, { productId: p.id, durationLabel: "1 semana", durationDays: 7, priceCents: 990 });
    expect(getVariant(db, v.id)?.price_cents).toBe(990);
    updateVariant(db, v.id, { priceCents: 1290 });
    expect(getVariant(db, v.id)?.price_cents).toBe(1290);

    updateProduct(db, p.id, { description: "Nova descricao" });
    expect(getProduct(db, p.id)?.description).toBe("Nova descricao");

    deleteProduct(db, p.id);
    expect(getProduct(db, p.id)).toBeUndefined();
    expect(getVariant(db, v.id)).toBeUndefined();
  });

  it("persiste settings", () => {
    const db = makeDb();
    setSetting(db, "store_name", "Loja Top");
    expect(getSetting(db, "store_name")).toBe("Loja Top");
  });

  it("nao apaga produto com pedidos: o painel deve desativar em vez disso", () => {
    const db = makeDb();
    const p = createProduct(db, { name: "Painel com venda" });
    const v = createVariant(db, { productId: p.id, durationLabel: "1 mes", priceCents: 1000 });
    createOrder(db, { userId: "u1", variantId: v.id, quantity: 1, unitPriceCents: 1000 });

    expect(() => deleteProduct(db, p.id)).toThrow();
    // fallback usado pelo painel
    updateProduct(db, p.id, { active: false });
    expect(getProduct(db, p.id)?.active).toBe(0);
  });
});
