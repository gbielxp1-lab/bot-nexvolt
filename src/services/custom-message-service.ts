import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  type Client,
  type TextChannel,
} from "discord.js";
import type { DB } from "../db/index";
import {
  clearCustomMessagePublished,
  deleteCustomMessage,
  getCustomMessage,
  setCustomMessagePublished,
  updateCustomMessage,
  type CustomMessagePatch,
  type CustomMessageRow,
} from "../db/repositories/custom-messages";
import { parseColor } from "./template-service";

export interface CustomButton {
  label: string;
  url?: string;
  action?: "store";
  emoji?: string;
}

export interface PublishResult {
  ok: boolean;
  action?: "created" | "edited";
  messageId?: string;
  error?: string;
}

// ---------------------------- botoes ----------------------------

export function parseButtons(json: string): CustomButton[] {
  try {
    const parsed = JSON.parse(json) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((b): b is CustomButton => typeof b === "object" && b !== null && typeof (b as CustomButton).label === "string")
      .slice(0, 5);
  } catch {
    return [];
  }
}

export function serializeButtons(buttons: CustomButton[]): string {
  return JSON.stringify(buttons.slice(0, 5));
}

/**
 * Formato por linha: `Rotulo | https://link | emoji` ou `Rotulo | loja | emoji`.
 * "loja" cria um botao que abre a loja; links devem ser http(s).
 */
export function parseButtonsInput(text: string): { buttons: CustomButton[]; invalid: string[] } {
  const buttons: CustomButton[] = [];
  const invalid: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [labelRaw, targetRaw, emojiRaw] = trimmed.split("|").map((s) => s.trim());
    if (!labelRaw || !targetRaw) {
      invalid.push(trimmed);
      continue;
    }
    const emoji = emojiRaw || undefined;
    if (/^https?:\/\//i.test(targetRaw)) {
      buttons.push({ label: labelRaw.slice(0, 80), url: targetRaw, ...(emoji ? { emoji } : {}) });
    } else if (/^(loja|store)$/i.test(targetRaw)) {
      buttons.push({ label: labelRaw.slice(0, 80), action: "store", ...(emoji ? { emoji } : {}) });
    } else {
      invalid.push(trimmed);
    }
  }
  return { buttons: buttons.slice(0, 5), invalid };
}

export function buttonsToInput(buttons: CustomButton[]): string {
  return buttons
    .map((b) => `${b.label} | ${b.url ?? "loja"}${b.emoji ? ` | ${b.emoji}` : ""}`)
    .join("\n");
}

// ---------------------------- payload ----------------------------

export function buildCustomMessagePayload(row: CustomMessageRow): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const embed = new EmbedBuilder().setColor(parseColor(row.color));
  if (row.title) embed.setTitle(row.title.slice(0, 256));
  if (row.description) embed.setDescription(row.description.slice(0, 4096));
  if (row.image_url) embed.setImage(row.image_url);
  if (row.thumbnail_url) embed.setThumbnail(row.thumbnail_url);
  if (row.footer) embed.setFooter({ text: row.footer.slice(0, 2048) });

  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  const buttons = parseButtons(row.buttons_json);
  if (buttons.length > 0) {
    const actionRow = new ActionRowBuilder<ButtonBuilder>();
    for (const button of buttons) {
      const builder = new ButtonBuilder().setLabel(button.label.slice(0, 80));
      if (button.emoji) {
        try {
          builder.setEmoji(button.emoji);
        } catch {
          // emoji invalido: ignora
        }
      }
      if (button.url) {
        builder.setStyle(ButtonStyle.Link).setURL(button.url);
      } else {
        builder.setStyle(ButtonStyle.Primary).setCustomId("custom:open-store");
      }
      actionRow.addComponents(builder);
    }
    components.push(actionRow);
  }
  return { embeds: [embed], components };
}

// ---------------------------- publicacao ----------------------------

async function fetchTextChannel(client: Client, channelId: string): Promise<TextChannel | null> {
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased() || !("send" in channel)) return null;
    return channel as TextChannel;
  } catch {
    return null;
  }
}

/** Apaga SOMENTE a mensagem que o proprio bot publicou (message_id rastreado). */
async function deleteTracked(client: Client, channelId: string, messageId: string): Promise<boolean> {
  const channel = await fetchTextChannel(client, channelId);
  if (!channel) return false;
  const message = await channel.messages.fetch(messageId).catch(() => null);
  if (!message) return false;
  // seguranca extra: nunca apagar mensagem de outro autor
  if (client.user && message.author.id !== client.user.id) return false;
  await message.delete().catch(() => undefined);
  return true;
}

export async function publishCustomMessage(client: Client, db: DB, id: number): Promise<PublishResult> {
  const row = getCustomMessage(db, id);
  if (!row) return { ok: false, error: "Mensagem nao encontrada." };
  if (!row.target_channel_id) return { ok: false, error: "Defina o canal de destino antes de publicar." };
  if (!row.title && !row.description.trim()) return { ok: false, error: "A mensagem esta vazia (titulo/descricao)." };

  const channel = await fetchTextChannel(client, row.target_channel_id);
  if (!channel) return { ok: false, error: "Canal invalido ou sem permissao de envio." };
  const payload = buildCustomMessagePayload(row);

  if (row.message_id) {
    if (row.published_channel_id === row.target_channel_id) {
      try {
        const message = await channel.messages.fetch(row.message_id);
        await message.edit({ embeds: payload.embeds, components: payload.components });
        setCustomMessagePublished(db, id, row.message_id, row.target_channel_id);
        return { ok: true, action: "edited", messageId: row.message_id };
      } catch {
        // mensagem foi apagada no Discord: publica uma nova (unica) abaixo
      }
    } else {
      // canal mudou: remove a mensagem antiga (que o bot criou) antes de publicar no novo
      await deleteTracked(client, row.published_channel_id!, row.message_id);
      clearCustomMessagePublished(db, id);
    }
  }

  const sent = await channel.send({ embeds: payload.embeds, components: payload.components });
  setCustomMessagePublished(db, id, sent.id, row.target_channel_id);
  return { ok: true, action: "created", messageId: sent.id };
}

export async function unpublishCustomMessage(
  client: Client,
  db: DB,
  id: number,
): Promise<{ ok: boolean; error?: string; deleted: boolean }> {
  const row = getCustomMessage(db, id);
  if (!row) return { ok: false, error: "Mensagem nao encontrada.", deleted: false };
  let deleted = false;
  if (row.message_id && row.published_channel_id) {
    deleted = await deleteTracked(client, row.published_channel_id, row.message_id);
  }
  clearCustomMessagePublished(db, id);
  return { ok: true, deleted };
}

export async function deleteCustomMessageEverywhere(
  client: Client,
  db: DB,
  id: number,
): Promise<{ ok: boolean }> {
  const row = getCustomMessage(db, id);
  if (!row) return { ok: true };
  if (row.message_id && row.published_channel_id) {
    await deleteTracked(client, row.published_channel_id, row.message_id);
  }
  deleteCustomMessage(db, id);
  return { ok: true };
}

/**
 * Atualiza a mensagem no banco. Se o modo automatico estiver ativo e ela ja
 * estiver publicada, atualiza tambem a mensagem existente no Discord.
 */
export async function updateCustomMessageAndSync(
  client: Client,
  db: DB,
  id: number,
  patch: CustomMessagePatch,
): Promise<{ row?: CustomMessageRow; publish?: PublishResult }> {
  const row = updateCustomMessage(db, id, patch);
  if (!row) return {};
  if (row.auto_sync && row.message_id) {
    const publish = await publishCustomMessage(client, db, id);
    return { row: getCustomMessage(db, id), publish };
  }
  return { row };
}
