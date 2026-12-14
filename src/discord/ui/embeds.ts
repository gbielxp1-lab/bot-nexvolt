import { EmbedBuilder } from "discord.js";
import type { RenderedTemplate } from "../../services/template-service";

export function toEmbedBuilder(t: RenderedTemplate): EmbedBuilder {
  const embed = new EmbedBuilder().setDescription(t.description).setColor(t.color);
  if (t.title) embed.setTitle(t.title);
  if (t.imageUrl) embed.setImage(t.imageUrl);
  if (t.thumbnailUrl) embed.setThumbnail(t.thumbnailUrl);
  if (t.footer) embed.setFooter({ text: t.footer });
  return embed;
}

export function simpleEmbed(title: string, description: string, color = 0x5865f2): EmbedBuilder {
  return new EmbedBuilder().setTitle(title).setDescription(description).setColor(color);
}

export function errorEmbed(description: string): EmbedBuilder {
  return new EmbedBuilder().setTitle("❌ Ocorreu um erro").setDescription(description).setColor(0xed4245);
}

export function successEmbed(description: string): EmbedBuilder {
  return new EmbedBuilder().setTitle("✅ Sucesso").setDescription(description).setColor(0x57f287);
}
