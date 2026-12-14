// Diagnostico de conexao com o Discord. Nao imprime tokens.
// Uso: npm run check:discord
import { Client, GatewayIntentBits } from "discord.js";
import { assertDiscordConfig, getConfig } from "../src/config";

async function main(): Promise<void> {
  const config = getConfig();
  assertDiscordConfig(config);

  const client = new Client({ intents: [GatewayIntentBits.Guilds] });
  const timeout = setTimeout(() => {
    console.error("TIMEOUT: nao foi possivel conectar ao Discord em 30s.");
    process.exit(1);
  }, 30_000);

  try {
    await client.login(config.discordToken);
    clearTimeout(timeout);
    console.log(`Conectado com sucesso como: ${client.user?.tag ?? "?"}`);
    console.log(`Servidores (guilds): ${client.guilds.cache.size}`);
    for (const cached of client.guilds.cache.values()) {
      // force: consulta via REST (o cache do gateway pode estar indisponivel logo apos o login)
      const guild = await client.guilds.fetch({ guild: cached.id, force: true });
      console.log(` - ${guild.name} (${guild.id})`);
    }
    await client.destroy();
  } catch (err) {
    clearTimeout(timeout);
    console.error("Falha na conexao com o Discord:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}

void main();
