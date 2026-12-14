// Teste ao vivo: entra em um canal de voz real, espera a conexao ficar pronta e sai.
import "dotenv/config";
import { Client, GatewayIntentBits } from "discord.js";
import { joinVoiceChannel, VoiceConnectionStatus, entersState } from "@discordjs/voice";

const VOICE_CHANNEL_ID = process.argv[2] ?? "1579719519440740511"; // ┃🏴・Call¹

async function main(): Promise<void> {
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });
  await client.login(process.env.DISCORD_TOKEN);
  const guildId = process.env.DISCORD_GUILD_ID!;
  const guild = await client.guilds.fetch({ guild: guildId, force: true });
  console.log(`Conectado como ${client.user?.tag} no servidor ${guild.name}`);

  const connection = joinVoiceChannel({
    channelId: VOICE_CHANNEL_ID,
    guildId,
    adapterCreator: guild.voiceAdapterCreator,
    selfMute: true,
    selfDeaf: true,
  });
  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
    console.log("VOZ CONECTADA. status:", connection.state.status, "| canal:", connection.joinConfig.channelId);
  } catch (err) {
    console.log("FALHA ao conectar na voz. status:", connection.state.status, "|", err instanceof Error ? err.message : err);
  } finally {
    connection.destroy();
    console.log("Desconectado do canal de voz.");
    await client.destroy();
  }
}

void main();
