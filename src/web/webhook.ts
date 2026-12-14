import type { Request, Response } from "express";
import type { Client } from "discord.js";
import type { DB } from "../db/index";
import { getConfig } from "../config";
import { logger } from "../logger";
import { getPayment, verifyWebhookSignature } from "../services/mercadopago";
import { confirmPayment } from "../services/payment-service";
import { deliverOrder } from "../services/delivery-service";
import { sendLog } from "../services/log-service";
import { syncCartForOrder } from "../services/cart-service";

function header(req: Request, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

export async function handleMercadoPagoWebhook(
  req: Request,
  res: Response,
  db: DB,
  client: Client,
): Promise<void> {
  const config = getConfig();
  const body = (req.body ?? {}) as Record<string, unknown>;
  const bodyData = (body.data ?? {}) as Record<string, unknown>;
  const queryDataId = typeof req.query["data.id"] === "string" ? req.query["data.id"] : undefined;
  const dataId = queryDataId ?? (bodyData.id !== undefined ? String(bodyData.id) : undefined);
  const type = (body.type as string | undefined) ?? (req.query.type as string | undefined);

  if (config.mpWebhookSecret) {
    const valid = verifyWebhookSignature({
      secret: config.mpWebhookSecret,
      xSignature: header(req, "x-signature"),
      xRequestId: header(req, "x-request-id"),
      dataId,
    });
    if (!valid) {
      logger.warn("Webhook Mercado Pago com assinatura invalida; ignorado.");
      res.status(401).json({ error: "invalid signature" });
      return;
    }
  } else {
    logger.warn(
      "MERCADOPAGO_WEBHOOK_SECRET nao configurado: a assinatura nao foi verificada (o status ainda sera confirmado na API oficial).",
    );
  }

  // Responde rapido: o Mercado Pago reenvia notificacoes que demoram.
  res.status(200).json({ received: true });

  if (!dataId) return;
  if (type && type !== "payment") return;
  if (!config.mpAccessToken) {
    logger.warn("MERCADOPAGO_ACCESS_TOKEN ausente; notificacao ignorada.");
    return;
  }

  try {
    const payment = await getPayment(config.mpAccessToken, dataId);
    const result = confirmPayment(db, payment);
    if (result.confirmed && result.orderId) {
      if (!result.alreadyProcessed) {
        await sendLog(client, db, "payment_approved", "Pagamento aprovado pelo Mercado Pago.", [
          { name: "Pedido", value: result.publicId ?? "-", inline: true },
          { name: "Valor", value: `R$ ${(payment.totalCents / 100).toFixed(2)}`, inline: true },
        ]);
      }
      await deliverOrder(client, db, result.orderId);
      await syncCartForOrder(client, db, result.orderId);
    } else if (payment.status === "rejected" || payment.status === "cancelled") {
      if (result.orderId) await syncCartForOrder(client, db, result.orderId);
      await sendLog(client, db, "payment_rejected", "Pagamento recusado/cancelado pelo Mercado Pago.", [
        { name: "Pedido", value: result.publicId ?? "-", inline: true },
        { name: "Status", value: `${payment.status} (${payment.statusDetail ?? "-"})`, inline: true },
      ]);
    }
  } catch (err) {
    logger.error("Falha ao processar notificacao do Mercado Pago", err);
    await sendLog(client, db, "system_error", "Falha ao processar notificacao de pagamento.", [
      { name: "Erro", value: (err instanceof Error ? err.message : String(err)).slice(0, 500) },
    ]);
  }
}
