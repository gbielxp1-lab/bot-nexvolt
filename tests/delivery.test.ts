import { describe, expect, it } from "vitest";
import type { Client } from "discord.js";
import { makeDb, seedVariant } from "./helpers";
import { addKeys, countKeys } from "../src/db/repositories/keys";
import { createOrder, getDeliveryByOrder, getOrderByPublicId } from "../src/db/repositories/orders";
import { confirmPayment } from "../src/services/payment-service";
import { deliverOrder } from "../src/services/delivery-service";
import type { MpPaymentInfo } from "../src/services/mercadopago";

function fakeClient(send: () => Promise<{ id: string }>): Client {
  return {
    users: { fetch: async () => ({ send }) },
    guilds: { cache: new Map() },
    channels: { fetch: async () => null },
  } as unknown as Client;
}

function approvedFor(publicId: string, amountCents: number, id = "MP-1"): MpPaymentInfo {
  return {
    id,
    status: "approved",
    statusDetail: "accredited",
    externalReference: publicId,
    totalCents: amountCents,
    paymentMethodId: "pix",
    raw: {},
  };
}

describe("entrega de keys", () => {
  it("mantem a key reservada quando a DM falha e entrega na tentativa seguinte", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-1"], "admin");
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });
    confirmPayment(db, approvedFor(order.public_id, 1990));

    const failClient = fakeClient(async () => {
      throw new Error("Cannot send messages to this user");
    });
    const first = await deliverOrder(failClient, db, order.id);
    expect(first.ok).toBe(false);
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("delivery_failed");
    expect(getDeliveryByOrder(db, order.id)?.status).toBe("failed");
    expect(countKeys(db, variantId).reserved).toBe(1);
    expect(countKeys(db, variantId).delivered).toBe(0);

    // "reinicio do bot": nova tentativa com cliente funcional
    const okClient = fakeClient(async () => ({ id: "dm-1" }));
    const second = await deliverOrder(okClient, db, order.id);
    expect(second.ok).toBe(true);
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("delivered");
    expect(getDeliveryByOrder(db, order.id)?.status).toBe("sent");
    expect(countKeys(db, variantId).reserved).toBe(0);
    expect(countKeys(db, variantId).delivered).toBe(1);

    // terceira chamada: nada a fazer
    const third = await deliverOrder(okClient, db, order.id);
    expect(third.alreadyDelivered).toBe(true);
  });

  it("nao envia a mesma key duas vezes em chamadas simultaneas", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-1"], "admin");
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });
    confirmPayment(db, approvedFor(order.public_id, 1990));

    let sends = 0;
    const slowClient = fakeClient(async () => {
      sends++;
      await new Promise((r) => setTimeout(r, 50));
      return { id: `dm-${sends}` };
    });
    const [a, b] = await Promise.all([
      deliverOrder(slowClient, db, order.id),
      deliverOrder(slowClient, db, order.id),
    ]);
    expect(sends).toBe(1);
    expect([a.inProgress, b.inProgress].filter(Boolean)).toHaveLength(1);
    expect(getDeliveryByOrder(db, order.id)?.status).toBe("sent");
  });
});
