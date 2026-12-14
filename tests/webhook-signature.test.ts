import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyWebhookSignature } from "../src/services/mercadopago";

const SECRET = "segredo-de-teste";
const DATA_ID = "123456";
const REQUEST_ID = "req-abc";
const TS = "1704908010";

function sign(manifest: string, secret = SECRET): string {
  return crypto.createHmac("sha256", secret).update(manifest).digest("hex");
}

describe("assinatura do webhook do Mercado Pago", () => {
  const manifest = `id:${DATA_ID};request-id:${REQUEST_ID};ts:${TS};`;

  it("aceita assinatura valida", () => {
    const v1 = sign(manifest);
    expect(
      verifyWebhookSignature({
        secret: SECRET,
        xSignature: `ts=${TS},v1=${v1}`,
        xRequestId: REQUEST_ID,
        dataId: DATA_ID,
      }),
    ).toBe(true);
  });

  it("rejeita assinatura adulterada", () => {
    expect(
      verifyWebhookSignature({
        secret: SECRET,
        xSignature: `ts=${TS},v1=${"a".repeat(64)}`,
        xRequestId: REQUEST_ID,
        dataId: DATA_ID,
      }),
    ).toBe(false);
  });

  it("rejeita segredo errado", () => {
    const v1 = sign(manifest, "outro-segredo");
    expect(
      verifyWebhookSignature({
        secret: SECRET,
        xSignature: `ts=${TS},v1=${v1}`,
        xRequestId: REQUEST_ID,
        dataId: DATA_ID,
      }),
    ).toBe(false);
  });

  it("rejeita cabecalho ausente ou data.id ausente", () => {
    expect(verifyWebhookSignature({ secret: SECRET, xSignature: undefined, xRequestId: REQUEST_ID, dataId: DATA_ID })).toBe(false);
    expect(verifyWebhookSignature({ secret: SECRET, xSignature: `ts=${TS},v1=abc`, xRequestId: REQUEST_ID, dataId: undefined })).toBe(false);
  });
});
