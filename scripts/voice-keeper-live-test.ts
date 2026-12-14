// Teste ao vivo do VoiceKeeper: usa o adaptador real e imprime todas as transicoes.
import "dotenv/config";
import { Client, GatewayIntentBits } from "discord.js";
import { VoiceKeeper, createDiscordVoiceAdapter } from "../src/services/voice-service";

const VOICE_CHANNEL_ID = process.argv[2] ?? "1579719519440740513";

async function main(): Promise<void> {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });
  await client.login(process.env.DISCORD_TOKEN);
  const guildId = process.env.DISCORD_GUILD_ID!;
  const guild = await client.guilds.fetch({ guild: guildId, force: true });
  console.log(`Logado como ${client.user?.tag} em ${guild.name}`);

  const keeper = new VoiceKeeper({
    getGuildId: () => guildId,
    getChannelId: () => VOICE_CHANNEL_ID,
    adapter: createDiscordVoiceAdapter(client),
    watchdogMs: 1_000,
    log: (level, message) => console.log(`[${level}] ${message}`),
  });
  keeper.start();
  await new Promise((r) => setTimeout(r, 12_000));
  keeper.stop();
  console.log("Teste encerrado.");
  await client.destroy();
}

void main();
