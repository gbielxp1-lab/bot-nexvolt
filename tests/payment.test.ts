import { describe, expect, it } from "vitest";
import { makeDb, seedVariant } from "./helpers";
import { addKeys, countKeys } from "../src/db/repositories/keys";
import { createOrder, getDeliveryByOrder, getOrderByPublicId } from "../src/db/repositories/orders";
import { confirmPayment } from "../src/services/payment-service";
import type { MpPaymentInfo } from "../src/services/mercadopago";

function payment(overrides: Partial<MpPaymentInfo> = {}): MpPaymentInfo {
  return {
    id: "MP-1",
    status: "approved",
    statusDetail: "accredited",
    externalReference: null,
    totalCents: 1990,
    paymentMethodId: "pix",
    raw: {},
    ...overrides,
  };
}

describe("confirmacao de pagamento", () => {
  it("confirma uma unica vez, reserva key e cria entrega", () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-1", "KEY-2"], "admin");
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });

    const first = confirmPayment(db, payment({ externalReference: order.public_id, totalCents: 1990 }));
    expect(first.confirmed).toBe(true);
    expect(first.alreadyProcessed).toBe(false);
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("paid");

    // notificacao repetida: idempotente
    const second = confirmPayment(db, payment({ externalReference: order.public_id, totalCents: 1990 }));
    expect(second.confirmed).toBe(true);
    expect(second.alreadyProcessed).toBe(true);

    const delivery = getDeliveryByOrder(db, order.id);
    expect(delivery).toBeDefined();
    expect(countKeys(db, variantId).reserved).toBe(1);
    expect(countKeys(db, variantId).available).toBe(1);
  });

  it("nao confirma quando o valor pago diverge do pedido", () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-1"], "admin");
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });
    const result = confirmPayment(db, payment({ externalReference: order.public_id, totalCents: 100 }));
    expect(result.confirmed).toBe(false);
    expect(result.reason).toBe("amount_mismatch");
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("pending");
  });

  it("nao confirma pagamento pendente (mantem) ou recusado (cancela)", () => {
    const db = makeDb();
    const { variantId } = seedVariant(db);
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });
    expect(confirmPayment(db, payment({ externalReference: order.public_id, status: "pending", totalCents: 1990 })).confirmed).toBe(false);
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("pending");
    expect(confirmPayment(db, payment({ externalReference: order.public_id, status: "rejected", totalCents: 1990 })).confirmed).toBe(false);
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("cancelled");
  });

  it("ignora pagamento sem pedido correspondente", () => {
    const db = makeDb();
    const result = confirmPayment(db, payment({ externalReference: "PED-NAOEXISTE" }));
    expect(result.confirmed).toBe(false);
    expect(result.reason).toBe("order_not_found");
  });

  it("cancela o pedido quando o Pix expira, mas entrega se o pagamento for aprovado depois", () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-1"], "admin");
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });

    const cancelled = confirmPayment(
      db,
      payment({ id: "MP-9", externalReference: order.public_id, status: "cancelled", statusDetail: "expired" }),
    );
    expect(cancelled.confirmed).toBe(false);
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("cancelled");

    // O cliente pagou antes do QR expirar de fato: o dinheiro entrou e deve ser entregue.
    const approved = confirmPayment(
      db,
      payment({ id: "MP-9", externalReference: order.public_id, status: "approved" }),
    );
    expect(approved.confirmed).toBe(true);
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("paid");
    expect(getDeliveryByOrder(db, order.id)).toBeDefined();
  });

  it("nao entrega a mesma key para dois pedidos", () => {
    const db = makeDb();
    const { variantId } = seedVariant(db);
    addKeys(db, variantId, ["UNICA"], "admin");
    const o1 = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });
    const o2 = createOrder(db, { userId: "u2", variantId, quantity: 1, unitPriceCents: 1990 });

    confirmPayment(db, payment({ id: "MP-1", externalReference: o1.public_id }));
    confirmPayment(db, payment({ id: "MP-2", externalReference: o2.public_id }));

    expect(getDeliveryByOrder(db, o1.id)).toBeDefined();
    expect(getDeliveryByOrder(db, o2.id)).toBeUndefined();
    expect(getOrderByPublicId(db, o2.public_id)?.status).toBe("paid"); // pago, aguardando estoque
    expect(countKeys(db, variantId).reserved).toBe(1);
  });
});
