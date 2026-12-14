import express, { type Express } from "express";
import type { Client } from "discord.js";
import type { DB } from "../db/index";
import { getConfig } from "../config";
import { logger } from "../logger";
import { handleMercadoPagoWebhook } from "./webhook";

export function createWebServer(db: DB, client: Client): Express {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.get("/health", (_req, res) => {
    res.json({ ok: true, uptime: process.uptime() });
  });
  app.get("/", (_req, res) => {
    res.json({ service: "discord-panel-store", ok: true });
  });
  app.post("/webhook/mercadopago", (req, res) => {
    void handleMercadoPagoWebhook(req, res, db, client);
  });
  return app;
}

export function startWebServer(db: DB, client: Client): ReturnType<Express["listen"]> {
  const app = createWebServer(db, client);
  const port = getConfig().port;
  const server = app.listen(port, () => {
    logger.info(`Servidor HTTP/webhook ouvindo na porta ${port}.`);
  });
  return server;
}
