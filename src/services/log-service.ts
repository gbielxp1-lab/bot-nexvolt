import type { Client } from "discord.js";
import { EmbedBuilder, ChannelType } from "discord.js";
import type { DB } from "../db/index";
import { getSetting } from "../db/repositories/settings";
import { logger } from "../logger";
import { truncate } from "../utils/text";

export type LogEvent =
  | "purchase_created"
  | "payment_pending"
  | "payment_approved"
  | "payment_rejected"
  | "key_delivered"
  | "delivery_failed"
  | "role_added"
  | "role_removed"
  | "admin_action"
  | "stock_added"
  | "member_joined"
  | "member_verified"
  | "verification_failed"
  | "system_error";

const EVENT_META: Record<LogEvent, { emoji: string; color: number; label: string }> = {
  purchase_created: { emoji: "🛒", color: 0x5865f2, label: "Nova compra" },
  payment_pending: { emoji: "⏳", color: 0xfee75c, label: "Pagamento pendente" },
  payment_approved: { emoji: "✅", color: 0x57f287, label: "Pagamento aprovado" },
  payment_rejected: { emoji: "❌", color: 0xed4245, label: "Pagamento recusado" },
  key_delivered: { emoji: "📦", color: 0x57f287, label: "Key entregue" },
  delivery_failed: { emoji: "⚠️", color: 0xed4245, label: "Falha na entrega" },
  role_added: { emoji: "🏷️", color: 0x57f287, label: "Cargo adicionado" },
  role_removed: { emoji: "🏷️", color: 0x9aa0a6, label: "Cargo removido" },
  admin_action: { emoji: "🛠️", color: 0x5865f2, label: "Acao administrativa" },
  stock_added: { emoji: "🔑", color: 0x5865f2, label: "Estoque adicionado" },
  member_joined: { emoji: "👋", color: 0x5865f2, label: "Novo membro" },
  member_verified: { emoji: "✅", color: 0x57f287, label: "Membro verificado" },
  verification_failed: { emoji: "🤖", color: 0xfee75c, label: "Falha na verificação" },
  system_error: { emoji: "🚨", color: 0xed4245, label: "Erro do sistema" },
};

/**
 * Envia um log para o canal configurado. NUNCA passe keys ou credenciais
 * nos campos: os logs podem ser vistos por outras pessoas.
 */
export async function sendLog(
  client: Client,
  db: DB,
  event: LogEvent,
  description: string,
  fields: Array<{ name: string; value: string; inline?: boolean }> = [],
): Promise<void> {
  const channelId = getSetting(db, "log_channel_id");
  if (!channelId) return;
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased() || channel.type === ChannelType.DM) return;
    if (!("send" in channel)) return;
    const meta = EVENT_META[event];
    const embed = new EmbedBuilder()
      .setTitle(`${meta.emoji} ${meta.label}`)
      .setDescription(truncate(description, 3900))
      .setColor(meta.color)
      .setTimestamp(new Date());
    if (fields.length > 0) embed.addFields(fields.slice(0, 20));
    await channel.send({ embeds: [embed] });
  } catch (err) {
    logger.warn(`Falha ao enviar log "${event}"`, err);
  }
}
