import { getConfig, assertDiscordConfig } from "./config";
import { openDatabase } from "./db/index";
import { migrate } from "./db/migrations";
import { createDiscordClient, loginDiscord } from "./discord/client";
import { startWebServer } from "./web/server";
import { startJobs } from "./jobs/scheduler";
import { startVoiceKeeper } from "./services/voice-service";
import { logger } from "./logger";

async function main(): Promise<void> {
  const config = getConfig();
  assertDiscordConfig(config);

  const db = openDatabase(config.databasePath);
  migrate(db);
  logger.info(`Banco de dados pronto: ${config.databasePath}`);
  logger.info(
    `Mercado Pago: ${
      !config.mpAccessToken
        ? "nao configurado (vendas Pix indisponiveis)"
        : `configurado${config.mpSandbox ? " (MERCADOPAGO_SANDBOX=true)" : ""}`
    }.`,
  );

  const client = createDiscordClient(db);
  await loginDiscord(client);

  startWebServer(db, client);
  startJobs(client, db);
  const voiceKeeper = startVoiceKeeper(client, db);

  logger.info("Bot pronto e operando.");

  const shutdown = (signal: string) => {
    logger.info(`Encerrando (${signal})...`);
    voiceKeeper.stop();
    client.destroy();
    process.exit(0);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((err) => {
  logger.error("Falha ao iniciar o bot", err);
  process.exit(1);
});
