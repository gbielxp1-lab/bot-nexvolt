import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  PermissionFlagsBits,
  type Client,
  type Guild,
  type GuildMember,
  type Message,
  type OverwriteResolvable,
  type TextChannel,
  type User,
} from "discord.js";
import type { DB } from "../db/index";
import { getSetting, getSettingBool, getSettingNumber, setSetting } from "../db/repositories/settings";
import { getConfig } from "../config";
import { logger } from "../logger";
import { formatDate, nowIso } from "../utils/time";
import {
  addParticipant,
  addStaffAction,
  claimTicket,
  closeTicketRow,
  countOpenTicketsForUser,
  createBoosterRedemption,
  createTicket,
  getActiveBoosterRedemption,
  getBoosterRedemption,
  getTicket,
  listTicketsDueForDeletion,
  markTicketDeleted,
  reassignTicket,
  removeParticipant,
  reopenTicketRow,
  setTicketChannel,
  setTicketControlMessage,
  updateBoosterRedemption,
  type TicketRow,
} from "../db/repositories/tickets";
import { getVariant } from "../db/repositories/products";
import { markKeyDelivered, reserveNextKey, releaseKey } from "../db/repositories/keys";

// ---------------------------- configuracao ----------------------------

export interface TicketConfig {
  enabled: boolean;
  panelChannelId: string | null;
  panelMessageId: string | null;
  panelMessageChannelId: string | null;
  categoryId: string | null;
  staffRoleIds: string[];
  logChannelId: string | null;
  maxPerUser: number;
  deleteSeconds: number;
  allowReopen: boolean;
  openMessage: string;
  closeMessage: string;
  boosterEnabled: boolean;
  boosterRoleId: string | null;
  boosterVariantId: number | null;
  boosterDurationDays: number;
}

export function getTicketConfig(db: DB): TicketConfig {
  const variantId = Number(getSetting(db, "tickets_booster_variant_id") ?? "");
  return {
    enabled: getSettingBool(db, "tickets_enabled"),
    panelChannelId: getSetting(db, "tickets_panel_channel_id") || null,
    panelMessageId: getSetting(db, "tickets_panel_message_id") || null,
    panelMessageChannelId: getSetting(db, "tickets_panel_message_channel_id") || null,
    categoryId: getSetting(db, "tickets_category_id") || null,
    staffRoleIds: (getSetting(db, "tickets_staff_role_ids") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    logChannelId: getSetting(db, "tickets_log_channel_id") || null,
    maxPerUser: Math.max(1, getSettingNumber(db, "tickets_max_per_user", 1)),
    deleteSeconds: Math.max(0, getSettingNumber(db, "tickets_delete_seconds", 60)),
    allowReopen: getSettingBool(db, "tickets_allow_reopen", true),
    openMessage: getSetting(db, "tickets_open_message") ?? "",
    closeMessage: getSetting(db, "tickets_close_message") ?? "",
    boosterEnabled: getSettingBool(db, "tickets_booster_enabled", true),
    boosterRoleId: getSetting(db, "tickets_booster_role_id") || null,
    boosterVariantId: Number.isInteger(variantId) && variantId > 0 ? variantId : null,
    boosterDurationDays: Math.max(1, getSettingNumber(db, "tickets_booster_duration_days", 30)),
  };
}

export const TICKET_CATEGORIES = [
  { key: "suporte", label: "Suporte técnico", emoji: "🛠️" },
  { key: "compras", label: "Problemas com compras", emoji: "💳" },
  { key: "keys", label: "Problemas com keys", emoji: "🔑" },
  { key: "booster", label: "Seja Booster", emoji: "🚀" },
  { key: "outros", label: "Outros assuntos", emoji: "💬" },
] as const;

export type TicketCategoryKey = (typeof TICKET_CATEGORIES)[number]["key"];

export function categoryLabel(key: string): string {
  const found = TICKET_CATEGORIES.find((c) => c.key === key);
  return found ? `${found.emoji} ${found.label}` : key;
}

// ---------------------------- permissões ----------------------------

export interface TicketOverwriteInput {
  everyoneId: string;
  userId: string;
  botId: string;
  staffRoleIds: string[];
}

export function buildTicketOverwrites(input: TicketOverwriteInput): OverwriteResolvable[] {
  const overwrites: OverwriteResolvable[] = [
    { id: input.everyoneId, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: input.userId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.EmbedLinks,
      ],
    },
    {
      id: input.botId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
      ],
    },
  ];
  for (const roleId of new Set(input.staffRoleIds)) {
    if (!roleId) continue;
    overwrites.push({
      id: roleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ManageMessages,
      ],
    });
  }
  return overwrites;
}

export function isTicketStaff(db: DB, member: GuildMember | null, userId: string): boolean {
  if (!member) return false;
  if (getConfig().ownerIds.includes(userId)) return true;
  if (
    member.permissions.has(PermissionFlagsBits.Administrator) ||
    member.permissions.has(PermissionFlagsBits.ManageGuild)
  ) {
    return true;
  }
  const adminRoleId = getSetting(db, "admin_role_id");
  if (adminRoleId && member.roles.cache.has(adminRoleId)) return true;
  return getTicketConfig(db).staffRoleIds.some((id) => member.roles.cache.has(id));
}

// ---------------------------- painel ----------------------------

export function buildTicketPanel(db: DB): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const embed = new EmbedBuilder()
    .setTitle("🎫 NEXVOLT Store • Central de Suporte")
    .setDescription(
      [
        "Bem-vindo(a) ao suporte da **NEXVOLT**.",
        "",
        "Escolha abaixo a categoria que combina com o seu caso e um **canal privado** será criado para você conversar diretamente com a equipe.",
        "",
        "**Categorias disponíveis:**",
        "🛠️ Suporte técnico\n💳 Problemas com compras\n🔑 Problemas com keys\n🚀 Seja Booster\n💬 Outros assuntos",
        "",
        "⚠️ Abra apenas um ticket por assunto e descreva o problema com detalhes.",
      ].join("\n"),
    )
    .setColor(0x1f6feb)
    .setFooter({ text: "NEXVOLT • Suporte" })
    .setTimestamp(new Date());

  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("ticket:open:suporte").setLabel("Suporte técnico").setEmoji("🛠️").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("ticket:open:compras").setLabel("Compras").setEmoji("💳").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("ticket:open:keys").setLabel("Keys").setEmoji("🔑").setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("ticket:open:booster").setLabel("Seja Booster").setEmoji("🚀").setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId("ticket:open:outros").setLabel("Outros").setEmoji("💬").setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row] };
}

async function fetchTextChannel(client: Client, channelId: string | null): Promise<TextChannel | null> {
  if (!channelId) return null;
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased() || !("send" in channel)) return null;
    return channel as TextChannel;
  } catch {
    return null;
  }
}

export interface PublishPanelResult {
  ok: boolean;
  action?: "created" | "edited";
  error?: string;
}

export async function publishTicketPanel(client: Client, db: DB): Promise<PublishPanelResult> {
  const config = getTicketConfig(db);
  if (!config.panelChannelId) return { ok: false, error: "Configure o canal do painel de tickets." };
  const channel = await fetchTextChannel(client, config.panelChannelId);
  if (!channel) return { ok: false, error: "Canal do painel inválido ou sem acesso." };
  const payload = buildTicketPanel(db);

  if (config.panelMessageId && config.panelMessageChannelId === config.panelChannelId) {
    try {
      const message = await channel.messages.fetch(config.panelMessageId);
      await message.edit(payload);
      return { ok: true, action: "edited" };
    } catch {
      // mensagem apagada: publica uma nova
    }
  }
  const sent = await channel.send(payload);
  setSetting(db, "tickets_panel_message_id", sent.id);
  setSetting(db, "tickets_panel_message_channel_id", channel.id);
  return { ok: true, action: "created" };
}

// ---------------------------- abertura ----------------------------

export interface OpenTicketResult {
  ok: boolean;
  ticketId?: number;
  channelId?: string;
  channelName?: string;
  number?: number;
  error?: string;
}

export function ticketChannelName(number: number): string {
  return `ticket-${String(number).padStart(4, "0")}`;
}

export async function openTicket(
  client: Client,
  db: DB,
  guild: Guild,
  user: User,
  categoryKey: string,
): Promise<OpenTicketResult> {
  const config = getTicketConfig(db);
  if (!config.enabled) return { ok: false, error: "O sistema de tickets está desativado." };
  if (!config.categoryId) return { ok: false, error: "A categoria de tickets não foi configurada." };
  const open = countOpenTicketsForUser(db, guild.id, user.id);
  if (open >= config.maxPerUser) {
    return { ok: false, error: `Você já tem ${open} ticket(s) aberto(s). O limite é ${config.maxPerUser}.` };
  }
  const category = await guild.channels.fetch(config.categoryId).catch(() => null);
  if (!category || category.type !== ChannelType.GuildCategory) {
    return { ok: false, error: "Categoria de tickets inválida." };
  }
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
    return { ok: false, error: "O bot não tem permissão de Gerenciar Canais." };
  }

  const ticketRow = createTicket(db, {
    guildId: guild.id,
    channelId: `pending-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    userId: user.id,
    category: categoryKey,
  });

  try {
    const channel = await guild.channels.create({
      name: ticketChannelName(ticketRow.number),
      type: ChannelType.GuildText,
      parent: category.id,
      topic: `Ticket #${ticketRow.number} • ${user.tag} (${user.id}) • ${categoryLabel(categoryKey)}`,
      permissionOverwrites: buildTicketOverwrites({
        everyoneId: guild.roles.everyone.id,
        userId: user.id,
        botId: client.user!.id,
        staffRoleIds: config.staffRoleIds,
      }),
    });

    // vincula o canal real ao ticket
    setTicketChannel(db, ticketRow.id, channel.id);

    const ticket = getTicket(db, ticketRow.id)!;
    const welcome = buildTicketWelcomeEmbed(db, ticket, user);
    const controls = buildTicketControls(db, ticket);
    const controlMessage = await channel.send({ embeds: [welcome], components: controls });
    setTicketControlMessage(db, ticketRow.id, controlMessage.id);
    addStaffAction(db, ticketRow.id, user.id, "opened");

    // Categoria Booster: valida o cargo e oferece o resgate
    if (categoryKey === "booster" && config.boosterEnabled) {
      const member = await guild.members.fetch(user.id).catch(() => null);
      const hasBooster = Boolean(member && config.boosterRoleId && member.roles.cache.has(config.boosterRoleId));
      const boosterEmbed = new EmbedBuilder()
        .setTitle("🚀 Benefício de Booster")
        .setDescription(
          hasBooster
            ? `Você é **Booster** do servidor! Clique no botão para solicitar sua key de otimização de ${config.boosterDurationDays} dias. Um resgate por vez.`
            : "Para resgatar o benefício você precisa **impulsionar o servidor** (possuir o cargo de Booster). Depois de impulsionar, reabra esta solicitação ou avise a equipe.",
        )
        .setColor(hasBooster ? 0x57f287 : 0xfee75c);
      await channel
        .send({
          embeds: [boosterEmbed],
          components: hasBooster
            ? [
                new ActionRowBuilder<ButtonBuilder>().addComponents(
                  new ButtonBuilder()
                    .setCustomId(`ticket:booster:${ticketRow.id}`)
                    .setLabel("Resgatar benefício")
                    .setEmoji("🎁")
                    .setStyle(ButtonStyle.Success),
                ),
              ]
            : [],
        })
        .catch(() => undefined);
    }

    return { ok: true, ticketId: ticketRow.id, channelId: channel.id, channelName: channel.name, number: ticketRow.number };
  } catch (err) {
    logger.error("Falha ao criar canal de ticket", err);
    markTicketDeleted(db, ticketRow.id);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export function buildTicketWelcomeEmbed(db: DB, ticket: TicketRow, user: User): EmbedBuilder {
  const config = getTicketConfig(db);
  const description = (config.openMessage || "Descreva seu problema com detalhes.")
    .replace(/\{cliente\}/g, `<@${user.id}>`)
    .replace(/\{categoria\}/g, categoryLabel(ticket.category))
    .replace(/\{pedido\}/g, `#${ticket.number}`);
  return new EmbedBuilder()
    .setTitle(`🎫 Ticket #${String(ticket.number).padStart(4, "0")} • ${categoryLabel(ticket.category)}`)
    .setDescription(description.slice(0, 4000))
    .setColor(0x1f6feb)
    .addFields(
      { name: "Aberto por", value: `<@${user.id}> (${user.tag ?? user.username})`, inline: true },
      { name: "Categoria", value: categoryLabel(ticket.category), inline: true },
      { name: "Atendente", value: ticket.claimed_by ? `<@${ticket.claimed_by}>` : "Aguardando equipe", inline: true },
    )
    .setFooter({ text: "NEXVOLT • Suporte" })
    .setTimestamp(new Date());
}

export function buildTicketControls(db: DB, ticket: TicketRow): ActionRowBuilder<ButtonBuilder>[] {
  if (ticket.status === "closed") {
    const config = getTicketConfig(db);
    if (!config.allowReopen) return [];
    return [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`ticket:reopen:${ticket.id}`).setLabel("Reabrir ticket").setEmoji("🔓").setStyle(ButtonStyle.Success),
      ),
    ];
  }
  return [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId(`ticket:claim:${ticket.id}`)
        .setLabel(ticket.claimed_by ? "Ticket assumido" : "Assumir ticket")
        .setEmoji("🙋")
        .setStyle(ButtonStyle.Primary)
        .setDisabled(Boolean(ticket.claimed_by)),
      new ButtonBuilder().setCustomId(`ticket:close:${ticket.id}`).setLabel("Fechar ticket").setEmoji("🔒").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`ticket:notify:${ticket.id}`).setLabel("Notificar usuário").setEmoji("🔔").setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`ticket:add:${ticket.id}`).setLabel("Adicionar membro").setEmoji("➕").setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`ticket:remove:${ticket.id}`).setLabel("Remover membro").setEmoji("➖").setStyle(ButtonStyle.Secondary),
    ),
  ];
}

// ---------------------------- gerenciamento ----------------------------

export interface SimpleResult {
  ok: boolean;
  error?: string;
  info?: string;
}

export function claimTicketAsStaff(db: DB, ticketId: number, staffId: string, staffIsAdmin: boolean): SimpleResult {
  const ticket = getTicket(db, ticketId);
  if (!ticket) return { ok: false, error: "Ticket não encontrado." };
  if (ticket.status !== "open") return { ok: false, error: "Ticket encerrado." };
  if (ticket.claimed_by && ticket.claimed_by !== staffId) {
    if (!staffIsAdmin) return { ok: false, error: `Este ticket já foi assumido por <@${ticket.claimed_by}>.` };
    reassignTicket(db, ticketId, staffId);
  } else {
    claimTicket(db, ticketId, staffId);
  }
  addStaffAction(db, ticketId, staffId, "claimed");
  return { ok: true };
}

export async function addTicketMember(
  channel: TextChannel,
  db: DB,
  ticket: TicketRow,
  memberId: string,
  addedBy: string,
): Promise<SimpleResult> {
  try {
    await channel.permissionOverwrites.edit(memberId, {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
    });
    addParticipant(db, ticket.id, memberId, addedBy);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function removeTicketMember(
  channel: TextChannel,
  db: DB,
  ticket: TicketRow,
  memberId: string,
): Promise<SimpleResult> {
  if (memberId === ticket.user_id) return { ok: false, error: "Não é possível remover o dono do ticket." };
  try {
    await channel.permissionOverwrites.delete(memberId);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const removed = removeParticipant(db, ticket.id, memberId);
  return removed ? { ok: true } : { ok: false, error: "Este membro não estava no ticket." };
}

// ---------------------------- transcript e encerramento ----------------------------

export interface TranscriptResult {
  text: string;
  messageCount: number;
}

function attachmentsOf(message: Message): Array<{ name?: string; url?: string }> {
  try {
    return [...message.attachments.values()].map((a) => ({ name: a.name, url: a.url }));
  } catch {
    return [];
  }
}

export async function generateTranscript(channel: TextChannel): Promise<TranscriptResult> {
  const lines: string[] = [
    `=== Transcript • #${channel.name} (${channel.id}) ===`,
    `Gerado em: ${nowIso()}`,
    "",
  ];
  const collected: Message[] = [];
  let before: string | undefined;
  for (;;) {
    const batch = await channel.messages.fetch({ limit: 100, before });
    if (batch.size === 0) break;
    collected.push(...batch.values());
    before = batch.last()?.id;
    if (batch.size < 100 || !before) break;
  }
  collected.reverse(); // ordem cronologica
  let count = 0;
  for (const message of collected) {
    count++;
    const when = message.createdAt ? message.createdAt.toISOString() : "";
    lines.push(`[${when}] ${message.author?.tag ?? message.author?.username ?? "?"} (${message.author?.id ?? "?"}): ${message.content ?? ""}`);
    for (const embed of message.embeds ?? []) {
      if (embed.title) lines.push(`   [embed] ${embed.title}`);
      if (embed.description) lines.push(`   [embed] ${embed.description.slice(0, 800)}`);
    }
    for (const attachment of attachmentsOf(message)) {
      lines.push(`   [anexo] ${attachment.name ?? "arquivo"}: ${attachment.url ?? ""}`);
    }
    if (lines.join("\n").length > 500_000) {
      lines.push("... (transcript truncado por tamanho)");
      return { text: lines.join("\n"), messageCount: count };
    }
  }
  return { text: lines.join("\n"), messageCount: count };
}

export interface CloseResult {
  ok: boolean;
  error?: string;
  messageCount?: number;
}

export async function closeTicket(
  client: Client,
  db: DB,
  ticketId: number,
  closerId: string,
  reason: string,
): Promise<CloseResult> {
  const ticket = getTicket(db, ticketId);
  if (!ticket) return { ok: false, error: "Ticket não encontrado." };
  if (ticket.status !== "open") return { ok: false, error: "Este ticket já está encerrado." };

  const config = getTicketConfig(db);
  const channel = await fetchTextChannel(client, ticket.channel_id);
  let transcript: TranscriptResult = { text: "(canal indisponível)", messageCount: 0 };
  if (channel) {
    try {
      transcript = await generateTranscript(channel);
    } catch (err) {
      logger.warn("Falha ao gerar transcript", err);
    }
  }
  const deleteAt =
    config.deleteSeconds > 0 ? new Date(Date.now() + config.deleteSeconds * 1000).toISOString() : null;
  closeTicketRow(db, ticketId, { closedBy: closerId, reason, transcript: transcript.text, deleteAt });
  addStaffAction(db, ticketId, closerId, "closed");

  const updated = getTicket(db, ticketId)!;
  await sendTicketLog(client, db, updated, config, "closed", { reason, transcript });

  if (channel) {
    await channel.permissionOverwrites
      .edit(ticket.user_id, { SendMessages: false })
      .catch(() => undefined);
    await channel.setName(`fechado-${String(ticket.number).padStart(4, "0")}`).catch(() => undefined);
    const embed = new EmbedBuilder()
      .setTitle("🔒 Ticket encerrado")
      .setDescription(
        `${config.closeMessage || "Ticket encerrado."}\n\n**Encerrado por:** <@${closerId}>\n**Motivo:** ${reason || "não informado"}`,
      )
      .setColor(0x9aa0a6)
      .setTimestamp(new Date());
    await channel.send({ embeds: [embed], components: buildTicketControls(db, updated) }).catch(() => undefined);
  }
  return { ok: true, messageCount: transcript.messageCount };
}

export async function reopenTicket(
  client: Client,
  db: DB,
  ticketId: number,
  byUserId: string,
): Promise<SimpleResult> {
  const config = getTicketConfig(db);
  if (!config.allowReopen) return { ok: false, error: "A reabertura de tickets está desativada." };
  const ticket = getTicket(db, ticketId);
  if (!ticket) return { ok: false, error: "Ticket não encontrado." };
  if (!reopenTicketRow(db, ticketId)) return { ok: false, error: "Somente tickets encerrados podem ser reabertos." };
  addStaffAction(db, ticketId, byUserId, "reopened");
  const channel = await fetchTextChannel(client, ticket.channel_id);
  if (channel) {
    await channel.permissionOverwrites
      .edit(ticket.user_id, { ViewChannel: true, SendMessages: true, ReadMessageHistory: true })
      .catch(() => undefined);
    await channel.setName(ticketChannelName(ticket.number)).catch(() => undefined);
    await channel.send({ content: `🔓 Ticket reaberto por <@${byUserId}>.` }).catch(() => undefined);
  }
  return { ok: true };
}

async function sendTicketLog(
  client: Client,
  db: DB,
  ticket: TicketRow,
  config: TicketConfig,
  event: "opened" | "closed" | "reopened",
  extra: { reason?: string; transcript?: TranscriptResult } = {},
): Promise<void> {
  if (!config.logChannelId) return;
  const channel = await fetchTextChannel(client, config.logChannelId);
  if (!channel) return;
  const title =
    event === "closed" ? "🔒 Ticket encerrado" : event === "reopened" ? "🔓 Ticket reaberto" : "🎫 Ticket aberto";
  const lines = [
    `**Ticket:** #${String(ticket.number).padStart(4, "0")} (\`${ticket.id}\`)`,
    `**Usuário:** <@${ticket.user_id}>`,
    `**Categoria:** ${categoryLabel(ticket.category)}`,
    `**Atendente:** ${ticket.claimed_by ? `<@${ticket.claimed_by}>` : "—"}`,
    `**Aberto em:** ${formatDate(ticket.created_at)}`,
  ];
  if (ticket.closed_at) lines.push(`**Encerrado em:** ${formatDate(ticket.closed_at)}`);
  if (ticket.closed_by) lines.push(`**Encerrado por:** <@${ticket.closed_by}>`);
  if (extra.reason) lines.push(`**Motivo:** ${extra.reason}`);
  const embed = new EmbedBuilder().setTitle(title).setDescription(lines.join("\n")).setColor(0x1f6feb).setTimestamp(new Date());
  const files =
    extra.transcript && event === "closed"
      ? [new AttachmentBuilder(Buffer.from(extra.transcript.text, "utf-8"), { name: `ticket-${ticket.number}.txt` })]
      : [];
  await channel.send({ embeds: [embed], files }).catch((err) => logger.warn("Falha ao enviar log de ticket", err));
}

export async function runTicketMaintenance(client: Client, db: DB): Promise<number> {
  let deleted = 0;
  for (const ticket of listTicketsDueForDeletion(db)) {
    const channel = await client.channels.fetch(ticket.channel_id).catch(() => null);
    if (channel && "delete" in channel) {
      await channel.delete("Ticket encerrado").catch(() => undefined);
    }
    markTicketDeleted(db, ticket.id);
    deleted++;
  }
  return deleted;
}

// ---------------------------- booster ----------------------------

export interface BoosterResult {
  ok: boolean;
  error?: string;
  redemptionId?: number;
}

export async function requestBoosterBenefit(
  db: DB,
  guild: Guild,
  member: GuildMember,
  ticket: TicketRow,
): Promise<BoosterResult> {
  const config = getTicketConfig(db);
  if (!config.boosterEnabled) return { ok: false, error: "O benefício de Booster está desativado." };
  if (!config.boosterRoleId) return { ok: false, error: "O cargo de Booster não foi configurado." };
  if (!config.boosterVariantId) return { ok: false, error: "A variação de key do benefício não foi configurada." };
  if (!member.roles.cache.has(config.boosterRoleId)) {
    return {
      ok: false,
      error: "Para resgatar o benefício você precisa impulsionar o servidor (possuir o cargo de Booster).",
    };
  }
  if (getActiveBoosterRedemption(db, guild.id, member.id)) {
    return { ok: false, error: "Você já tem uma solicitação/resgate de Booster em andamento." };
  }
  const redemption = createBoosterRedemption(db, {
    guildId: guild.id,
    userId: member.id,
    ticketId: ticket.id,
    variantId: config.boosterVariantId,
  });
  return { ok: true, redemptionId: redemption.id };
}

export async function approveBoosterBenefit(
  client: Client,
  db: DB,
  redemptionId: number,
  staffId: string,
): Promise<BoosterResult> {
  const redemption = getBoosterRedemption(db, redemptionId);
  if (!redemption || redemption.status !== "requested") {
    return { ok: false, error: "Solicitação inválida ou já processada." };
  }
  const config = getTicketConfig(db);
  const variant = redemption.variant_id ? getVariant(db, redemption.variant_id) : undefined;
  if (!variant) {
    updateBoosterRedemption(db, redemptionId, { status: "failed", error: "Variação inexistente", approvedBy: staffId });
    return { ok: false, error: "A variação do benefício não existe mais." };
  }
  const key = reserveNextKey(db, variant.id, null);
  if (!key) {
    updateBoosterRedemption(db, redemptionId, { status: "failed", error: "Sem estoque", approvedBy: staffId });
    return { ok: false, error: "Sem keys em estoque para o benefício. Adicione keys na variação configurada." };
  }
  try {
    const user = await client.users.fetch(redemption.user_id);
    const embed = new EmbedBuilder()
      .setTitle("🎁 Benefício de Booster aprovado!")
      .setDescription(
        `Sua key de otimização (${config.boosterDurationDays} dias) chegou!\n\n\`\`\`\n${key.key_value}\n\`\`\`\n\nObrigado por impulsionar a NEXVOLT! 💙`,
      )
      .setColor(0x57f287)
      .setFooter({ text: "NEXVOLT Store • Benefício de Booster" })
      .setTimestamp(new Date());
    await user.send({ embeds: [embed] });
  } catch (err) {
    releaseKey(db, key.id);
    updateBoosterRedemption(db, redemptionId, {
      status: "failed",
      error: err instanceof Error ? err.message : String(err),
      approvedBy: staffId,
    });
    return { ok: false, error: "Não consegui enviar a DM ao membro. A key foi devolvida ao estoque." };
  }
  markKeyDelivered(db, key.id);
  updateBoosterRedemption(db, redemptionId, { status: "delivered", keyId: key.id, approvedBy: staffId });
  return { ok: true };
}

export function denyBoosterBenefit(db: DB, redemptionId: number, staffId: string): BoosterResult {
  const redemption = getBoosterRedemption(db, redemptionId);
  if (!redemption || redemption.status !== "requested") return { ok: false, error: "Solicitação inválida." };
  updateBoosterRedemption(db, redemptionId, { status: "denied", approvedBy: staffId });
  return { ok: true };
}
