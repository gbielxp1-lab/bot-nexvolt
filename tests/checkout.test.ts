import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeDb, seedVariant } from "./helpers";
import { addKeys } from "../src/db/repositories/keys";
import { getVariantWithProduct } from "../src/db/repositories/products";
import { getOrderByPublicId, listUserOrders } from "../src/db/repositories/orders";
import { startCheckout } from "../src/services/order-service";
import { createPixPayment, getPayment } from "../src/services/mercadopago";
import { getConfig, resetConfig } from "../src/config";
import { isoWithSaoPauloOffset } from "../src/utils/time";

const PIX_RESPONSE = {
  id: 555,
  status: "pending",
  status_detail: "pending_waiting_transfer",
  transaction_amount: 19.9,
  external_reference: "PED-TESTE",
  payment_method_id: "pix",
  point_of_interaction: {
    transaction_data: { qr_code: "00020126pix-copia-e-cola", qr_code_base64: "iVBORw0KGgo=" },
  },
};

function mockFetch(response: unknown = PIX_RESPONSE, status = 200) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: unknown, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify(response), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return calls;
}

beforeEach(() => {
  process.env.MERCADOPAGO_ACCESS_TOKEN = "token-de-teste";
  delete process.env.PUBLIC_BASE_URL;
  resetConfig();
});

afterEach(() => {
  vi.unstubAllGlobals();
  resetConfig();
});

describe("criacao de cobranca Pix", () => {
  it("sem webhook publico, omite notification_url e devolve QR + copia e cola", async () => {
    const calls = mockFetch();
    const pix = await createPixPayment("token-de-teste", {
      orderPublicId: "PED-1",
      amountCents: 1990,
      description: "Painel A - 1 mes",
      payerEmail: "a@b.com",
      discordUserId: "1",
      variantId: 2,
    });
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body.notification_url).toBeUndefined();
    expect(body.payment_method_id).toBe("pix");
    expect(body.external_reference).toBe("PED-1");
    expect(pix.qrCode).toBe("00020126pix-copia-e-cola");
    expect(pix.qrCodeBase64).toBe("iVBORw0KGgo=");
    expect(pix.id).toBe("555");
  });

  it("com webhook publico, inclui notification_url", async () => {
    const calls = mockFetch();
    await createPixPayment("token-de-teste", {
      orderPublicId: "PED-2",
      amountCents: 100,
      description: "x",
      payerEmail: "a@b.com",
      notificationUrl: "https://loja.example.com/webhook/mercadopago",
      discordUserId: "1",
      variantId: 2,
    });
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body.notification_url).toBe("https://loja.example.com/webhook/mercadopago");
  });

  it("consulta o status diretamente pela API do Mercado Pago", async () => {
    const calls = mockFetch({ ...PIX_RESPONSE, status: "approved", status_detail: "accredited" });
    const info = await getPayment("token-de-teste", "555");
    expect(calls[0].url).toContain("/v1/payments/555");
    expect(info.status).toBe("approved");
    expect(info.totalCents).toBe(1990);
  });
});

describe("checkout local sem webhook", () => {
  it("cria o pedido e guarda QR/copia e cola mesmo sem PUBLIC_BASE_URL", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-1"], "admin");
    const variant = getVariantWithProduct(db, variantId)!;
    const calls = mockFetch();

    const { order, pix } = await startCheckout(db, getConfig(), {
      variant,
      userId: "u1",
      payerEmail: "u1@example.com",
      guildId: "g1",
      channelId: "c1",
    });

    expect(pix.qrCode).toBeTruthy();
    const stored = getOrderByPublicId(db, order.public_id)!;
    expect(stored.mp_payment_id).toBe("555");
    expect(stored.pix_code).toBe("00020126pix-copia-e-cola");
    expect(stored.pix_qr_base64).toBe("iVBORw0KGgo=");
    expect(stored.expires_at).toBeTruthy();
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body.notification_url).toBeUndefined();
    expect(body.date_of_expiration).toMatch(/-03:00$/);
  });

  it("formata a expiracao no fuso de Sao Paulo", () => {
    expect(isoWithSaoPauloOffset(new Date("2026-12-09T12:00:00Z"))).toBe("2026-12-09T09:00:00.000-03:00");
  });

  it("com PUBLIC_BASE_URL, envia a URL do webhook ao Mercado Pago", async () => {
    process.env.PUBLIC_BASE_URL = "https://loja.example.com";
    resetConfig();
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-1"], "admin");
    const variant = getVariantWithProduct(db, variantId)!;
    const calls = mockFetch();

    await startCheckout(db, getConfig(), {
      variant,
      userId: "u1",
      payerEmail: "u1@example.com",
      guildId: "g1",
      channelId: "c1",
    });
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body.notification_url).toBe("https://loja.example.com/webhook/mercadopago");
  });

  it("se a criacao falhar no Mercado Pago, o pedido e cancelado (nao fica pendente)", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-1"], "admin");
    const variant = getVariantWithProduct(db, variantId)!;
    mockFetch({ error: "boom" }, 500);

    await expect(
      startCheckout(db, getConfig(), {
        variant,
        userId: "u1",
        payerEmail: "u1@example.com",
        guildId: "g1",
        channelId: "c1",
      }),
    ).rejects.toThrow(/Mercado Pago/);
    expect(listUserOrders(db, "u1")[0].status).toBe("cancelled");
  });
});
