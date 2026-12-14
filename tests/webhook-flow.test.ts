import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, Response } from "express";
import type { Client } from "discord.js";
import { makeDb, seedVariant } from "./helpers";
import { addKeys, countKeys } from "../src/db/repositories/keys";
import { createOrder, getDeliveryByOrder, getOrderByPublicId } from "../src/db/repositories/orders";
import { getPaymentByMpId } from "../src/db/repositories/orders";
import { handleMercadoPagoWebhook } from "../src/web/webhook";
import { resetConfig } from "../src/config";

const SECRET = "webhook-secret";
const PAYMENT_ID = "999";
const REQUEST_ID = "req-1";
const TS = "1704908010";

function signatureFor(dataId: string): string {
  const manifest = `id:${dataId};request-id:${REQUEST_ID};ts:${TS};`;
  const v1 = crypto.createHmac("sha256", SECRET).update(manifest).digest("hex");
  return `ts=${TS},v1=${v1}`;
}

function makeReq(dataId: string, signature: string): Request {
  return {
    headers: { "x-signature": signature, "x-request-id": REQUEST_ID },
    query: { "data.id": dataId, type: "payment" },
    body: { type: "payment", data: { id: dataId } },
  } as unknown as Request;
}

function makeRes(): { res: Response; result: { status?: number; body?: unknown } } {
  const result: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      result.status = code;
      return this;
    },
    json(body: unknown) {
      result.body = body;
      return this;
    },
  } as unknown as Response;
  return { res, result };
}

function fakeClient(): Client {
  return {
    users: { fetch: async () => ({ send: async () => ({ id: "dm-1" }) }) },
    guilds: { cache: new Map() },
    channels: { fetch: async () => null },
  } as unknown as Client;
}

describe("fluxo do webhook do Mercado Pago", () => {
  beforeEach(() => {
    process.env.MERCADOPAGO_WEBHOOK_SECRET = SECRET;
    process.env.MERCADOPAGO_ACCESS_TOKEN = "test-token";
    resetConfig();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.MERCADOPAGO_WEBHOOK_SECRET;
    delete process.env.MERCADOPAGO_ACCESS_TOKEN;
    resetConfig();
  });

  function mockMpApi(externalReference: string, amount: number): void {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            id: Number(PAYMENT_ID),
            status: "approved",
            status_detail: "accredited",
            transaction_amount: amount,
            external_reference: externalReference,
            payment_method_id: "pix",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      ),
    );
  }

  it("confirma o pagamento e entrega a key apos assinatura valida", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-INTEGRATION"], "admin");
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });
    mockMpApi(order.public_id, 19.9);

    const { res, result } = makeRes();
    await handleMercadoPagoWebhook(makeReq(PAYMENT_ID, signatureFor(PAYMENT_ID)), res, db, fakeClient());

    expect(result.status).toBe(200);
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("delivered");
    expect(getDeliveryByOrder(db, order.id)?.status).toBe("sent");
    expect(getPaymentByMpId(db, PAYMENT_ID)?.status).toBe("approved");
    expect(countKeys(db, variantId).delivered).toBe(1);

    // notificacao repetida: idempotente
    const again = makeRes();
    await handleMercadoPagoWebhook(makeReq(PAYMENT_ID, signatureFor(PAYMENT_ID)), again.res, db, fakeClient());
    expect(again.result.status).toBe(200);
    expect(countKeys(db, variantId).delivered).toBe(1);
    expect(getDeliveryByOrder(db, order.id)?.attempts).toBe(1);
  });

  it("rejeita assinatura invalida sem tocar no pedido", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db);
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });
    mockMpApi(order.public_id, 19.9);

    const { res, result } = makeRes();
    await handleMercadoPagoWebhook(makeReq(PAYMENT_ID, "ts=1,v1=assinatura-falsa"), res, db, fakeClient());

    expect(result.status).toBe(401);
    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("pending");
  });

  it("nao confirma quando o valor pago diverge do pedido", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-X"], "admin");
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 1990 });
    mockMpApi(order.public_id, 1.0);

    const { res } = makeRes();
    await handleMercadoPagoWebhook(makeReq(PAYMENT_ID, signatureFor(PAYMENT_ID)), res, db, fakeClient());

    expect(getOrderByPublicId(db, order.public_id)?.status).toBe("pending");
    expect(getDeliveryByOrder(db, order.id)).toBeUndefined();
    expect(countKeys(db, variantId).available).toBe(1);
  });
});
