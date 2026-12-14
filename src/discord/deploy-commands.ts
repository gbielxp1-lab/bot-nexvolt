import { REST, Routes } from "discord.js";
import { getConfig, assertDiscordConfig } from "../config";
import { buildCommands } from "./commands";

export async function deployCommands(): Promise<number> {
  const config = getConfig();
  assertDiscordConfig(config);
  const rest = new REST({ version: "10" }).setToken(config.discordToken);
  const body = buildCommands();
  const route = config.discordGuildId
    ? Routes.applicationGuildCommands(config.discordClientId, config.discordGuildId)
    : Routes.applicationCommands(config.discordClientId);
  await rest.put(route, { body });
  return body.length;
}

if (require.main === module) {
  deployCommands()
    .then((count) => {
      const config = getConfig();
      console.log(
        `${count} comandos registrados ${config.discordGuildId ? `no servidor ${config.discordGuildId}` : "globalmente"} (pode levar alguns minutos para aparecer se global).`,
      );
      process.exit(0);
    })
    .catch((err) => {
      console.error("Falha ao registrar comandos:", err);
      process.exit(1);
    });
}
