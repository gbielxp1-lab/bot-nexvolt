import crypto from "node:crypto";
import { formatBRL } from "../utils/text";
import type { VariantWithProduct } from "../types";

export interface PixPaymentResult {
  id: string;
  status: string;
  statusDetail: string | null;
  qrCode: string;
  qrCodeBase64: string | null;
  ticketUrl: string | null;
  totalCents: number;
}

export interface MpPaymentInfo {
  id: string;
  status: string;
  statusDetail: string | null;
  externalReference: string | null;
  totalCents: number;
  paymentMethodId: string | null;
  raw: Record<string, unknown>;
}

const API_BASE = "https://api.mercadopago.com";

function authHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
  };
}

async function mpFetch<T>(
  accessToken: string,
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: { ...authHeaders(accessToken), ...(init?.headers as Record<string, string> | undefined) },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Mercado Pago API ${init?.method ?? "GET"} ${path} falhou (${res.status}): ${text.slice(0, 500)}`);
  }
  return JSON.parse(text) as T;
}

interface MpPaymentResponse {
  id: number | string;
  status: string;
  status_detail?: string;
  transaction_amount?: number;
  external_reference?: string;
  payment_method_id?: string;
  point_of_interaction?: {
    transaction_data?: {
      qr_code?: string;
      qr_code_base64?: string;
      ticket_url?: string;
    };
  };
}

export async function createPixPayment(
  accessToken: string,
  input: {
    orderPublicId: string;
    amountCents: number;
    description: string;
    payerEmail: string;
    notificationUrl?: string;
    dateOfExpiration?: string;
    discordUserId: string;
    variantId: number;
  },
): Promise<PixPaymentResult> {
  const body = {
    transaction_amount: Number((input.amountCents / 100).toFixed(2)),
    description: input.description,
    payment_method_id: "pix",
    external_reference: input.orderPublicId,
    notification_url: input.notificationUrl,
    date_of_expiration: input.dateOfExpiration,
    payer: { email: input.payerEmail },
    metadata: {
      order_public_id: input.orderPublicId,
      discord_user_id: input.discordUserId,
      variant_id: input.variantId,
    },
  };
  const data = await mpFetch<MpPaymentResponse>(accessToken, "/v1/payments", {
    method: "POST",
    headers: { "X-Idempotency-Key": `order-${input.orderPublicId}` },
    body: JSON.stringify(body),
  });
  const tx = data.point_of_interaction?.transaction_data;
  if (!tx?.qr_code) {
    throw new Error("Mercado Pago nao retornou o codigo Pix (qr_code) na resposta.");
  }
  return {
    id: String(data.id),
    status: data.status,
    statusDetail: data.status_detail ?? null,
    qrCode: tx.qr_code,
    qrCodeBase64: tx.qr_code_base64 ?? null,
    ticketUrl: tx.ticket_url ?? null,
    totalCents: Math.round((data.transaction_amount ?? input.amountCents / 100) * 100),
  };
}

export async function getPayment(accessToken: string, paymentId: string): Promise<MpPaymentInfo> {
  const data = await mpFetch<MpPaymentResponse>(accessToken, `/v1/payments/${encodeURIComponent(paymentId)}`);
  return {
    id: String(data.id),
    status: data.status,
    statusDetail: data.status_detail ?? null,
    externalReference: data.external_reference ?? null,
    totalCents: Math.round((data.transaction_amount ?? 0) * 100),
    paymentMethodId: data.payment_method_id ?? null,
    raw: data as unknown as Record<string, unknown>,
  };
}

export function isPaymentApproved(status: string): boolean {
  return status === "approved" || status === "accredited";
}

/**
 * Verifica a assinatura x-signature do webhook do Mercado Pago.
 * Manifesto oficial: id:<data.id>;request-id:<x-request-id>;ts:<ts>;
 * HMAC-SHA256 com a assinatura secreta configurada no painel do Mercado Pago.
 */
export function verifyWebhookSignature(input: {
  secret: string;
  xSignature: string | undefined;
  xRequestId: string | undefined;
  dataId: string | undefined;
}): boolean {
  if (!input.xSignature || !input.dataId) return false;
  const parts = input.xSignature.split(",");
  let ts: string | null = null;
  let v1: string | null = null;
  for (const part of parts) {
    const [k, ...rest] = part.split("=");
    const value = rest.join("=");
    if (k.trim() === "ts") ts = value.trim();
    if (k.trim() === "v1") v1 = value.trim();
  }
  if (!ts || !v1) return false;
  const manifest = `id:${input.dataId};request-id:${input.xRequestId ?? ""};ts:${ts};`;
  const expected = crypto.createHmac("sha256", input.secret).update(manifest).digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(v1, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function describeVariant(variant: VariantWithProduct): string {
  return `${variant.product_name} - ${variant.duration_label} (${formatBRL(variant.price_cents)})`;
}
