import { describe, expect, it } from "vitest";
import { makeDb, seedVariant } from "./helpers";
import { addKeys, countKeys, markKeyDelivered, reserveNextKey } from "../src/db/repositories/keys";
import { createOrder } from "../src/db/repositories/orders";
import { transaction } from "../src/db/index";

describe("estoque de keys", () => {
  it("adiciona keys em lote e ignora duplicadas", () => {
    const db = makeDb();
    const { variantId } = seedVariant(db);
    const r1 = addKeys(db, variantId, ["KEY-A", "KEY-B", "KEY-A"], "admin");
    expect(r1.added).toBe(2);
    expect(r1.duplicates).toHaveLength(1);

    // mesma key em outra variacao tambem e rejeitada (unique global)
    const other = seedVariant(db);
    const r2 = addKeys(db, other.variantId, ["KEY-A", "KEY-C"], "admin");
    expect(r2.added).toBe(1);
    expect(r2.duplicates).toEqual(["KEY-A"]);
    expect(countKeys(db, variantId).available).toBe(2);
  });

  it("reserva keys de forma unica e atomica", () => {
    const db = makeDb();
    const { variantId } = seedVariant(db);
    addKeys(db, variantId, ["K1", "K2"], "admin");
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });

    const k1 = transaction(db, () => reserveNextKey(db, variantId, order.id));
    const k2 = transaction(db, () => reserveNextKey(db, variantId, order.id));
    const k3 = transaction(db, () => reserveNextKey(db, variantId, order.id));
    expect(k1?.key_value).toBe("K1");
    expect(k2?.key_value).toBe("K2");
    expect(k3).toBeNull();

    markKeyDelivered(db, k1!.id);
    const counts = countKeys(db, variantId);
    expect(counts.available).toBe(0);
    expect(counts.reserved).toBe(1);
    expect(counts.delivered).toBe(1);
  });

  it("a mesma key nunca e reservada duas vezes", () => {
    const db = makeDb();
    const { variantId } = seedVariant(db);
    addKeys(db, variantId, ["UNICA"], "admin");
    const o1 = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });
    const o2 = createOrder(db, { userId: "u2", variantId, quantity: 1, unitPriceCents: 100 });
    const a = transaction(db, () => reserveNextKey(db, variantId, o1.id));
    const b = transaction(db, () => reserveNextKey(db, variantId, o2.id));
    expect(a?.key_value).toBe("UNICA");
    expect(b).toBeNull();
  });
});
