import { Client, GatewayIntentBits } from "discord.js";
import type { DB } from "../db/index";
import { getConfig, assertDiscordConfig } from "../config";
import { logger } from "../logger";
import { handleInteraction } from "./interactions/router";
import { handleMemberJoin } from "../services/verification-service";
import { handleProtectionMessage, handleLinkGuardMessage } from "../services/protection-service";

export function createDiscordClient(db: DB): Client {
  const config = getConfig();
  assertDiscordConfig(config);
  const intents = [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMessages,
  ];
  // GuildMembers e um intent privilegiado: so e solicitado quando habilitado
  // no Developer Portal e em ENABLE_MEMBER_EVENTS=true.
  if (config.enableMemberEvents) intents.push(GatewayIntentBits.GuildMembers);
  // MessageContent e privilegiado: necessario para detectar links.
  if (config.enableMessageContent) intents.push(GatewayIntentBits.MessageContent);
  const client = new Client({ intents });
  client.on("interactionCreate", (interaction) => {
    void handleInteraction(interaction, db);
  });
  client.on("guildMemberAdd", (member) => {
    void handleMemberJoin(client, db, member);
  });
  client.on("messageCreate", (message) => {
    void handleProtectionMessage(client, db, message);
    void handleLinkGuardMessage(client, db, message);
  });
  client.on("error", (err) => logger.error("Erro do cliente Discord", err));
  client.on("warn", (msg) => logger.warn(`Discord: ${msg}`));
  return client;
}

export async function loginDiscord(client: Client): Promise<void> {
  const config = getConfig();
  await client.login(config.discordToken);
  logger.info(`Conectado como ${client.user?.tag ?? "?"}.`);
}
