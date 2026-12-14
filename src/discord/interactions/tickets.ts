import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type Guild,
  type GuildMember,
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
  type TextChannel,
} from "discord.js";
import type { DB } from "../../db/index";
import { getSetting, setSetting } from "../../db/repositories/settings";
import { addAdminLog } from "../../db/repositories/logs";
import {
  getTicket,
  getTicketByChannel,
  listBoosterRedemptions,
  listOpenTickets,
  listTicketHistory,
} from "../../db/repositories/tickets";
import {
  addTicketMember,
  approveBoosterBenefit,
  buildTicketControls,
  buildTicketWelcomeEmbed,
  categoryLabel,
  claimTicketAsStaff,
  closeTicket,
  denyBoosterBenefit,
  getTicketConfig,
  isTicketStaff,
  openTicket,
  publishTicketPanel,
  removeTicketMember,
  reopenTicket,
  requestBoosterBenefit,
} from "../../services/ticket-service";
import { contextFrom, isAdmin } from "../permissions";
import { formatDate } from "../../utils/time";

interface Payload {
  embeds: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
}

const BLUE = 0x1f6feb;
const DARK = 0x0b0b0f;
const GRAY = 0x9aa0a6;

// ---------------------------- helpers ----------------------------

function embed(title: string, description: string, color = BLUE): EmbedBuilder {
  return new EmbedBuilder().setTitle(title).setDescription(description.slice(0, 4000)).setColor(color).setTimestamp(new Date());
}

async function respond(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  payload: Payload,
): Promise<void> {
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await interaction.update(payload as never);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral } as never);
  }
}

async function ephemeralReply(interaction: ButtonInteraction | ModalSubmitInteraction, payload: Payload): Promise<void> {
  if (interaction.deferred || interaction.replied) await interaction.editReply(payload as never);
  else await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral } as never);
}

function modal(customId: string, title: string, inputs: TextInputBuilder[]): ModalBuilder {
  const m = new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45));
  for (const input of inputs.slice(0, 5)) m.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return m;
}

function input(
  id: string,
  label: string,
  opts: { value?: string | null; required?: boolean; paragraph?: boolean; max?: number; placeholder?: string } = {},
): TextInputBuilder {
  const t = new TextInputBuilder()
    .setCustomId(id)
    .setLabel(label.slice(0, 45))
    .setStyle(opts.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
    .setRequired(opts.required ?? false)
    .setMaxLength(opts.max ?? 500);
  if (opts.value) t.setValue(opts.value.slice(0, opts.max ?? 500));
  if (opts.placeholder) t.setPlaceholder(opts.placeholder);
  return t;
}

async function fetchTextChannel(client: ButtonInteraction["client"], channelId: string): Promise<TextChannel | null> {
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased() || !("send" in channel)) return null;
    return channel as TextChannel;
  } catch {
    return null;
  }
}

/** Agenda a remoção de uma resposta efêmera (best-effort, nunca lanca). */
export function scheduleEphemeralDeletion(
  interaction: { deleteReply: () => Promise<unknown> },
  delayMs = 30_000,
): NodeJS.Timeout {
  const timer = setTimeout(() => {
    void Promise.resolve()
      .then(() => interaction.deleteReply())
      .catch(() => undefined);
  }, delayMs);
  timer.unref?.();
  return timer;
}

// ============================================================
// CLIENTE • PAINEL E ACOES DO TICKET
// ============================================================

async function refreshControlMessage(channel: TextChannel, db: DB, ticketId: number): Promise<void> {
  const ticket = getTicket(db, ticketId);
  if (!ticket?.control_message_id) return;
  const message = await channel.messages.fetch(ticket.control_message_id).catch(() => null);
  if (!message) return;
  const user = await message.client.users.fetch(ticket.user_id).catch(() => null);
  if (!user) return;
  await message
    .edit({ embeds: [buildTicketWelcomeEmbed(db, ticket, user)], components: buildTicketControls(db, ticket) })
    .catch(() => undefined);
}

export async function handleTicketComponent(
  interaction: ButtonInteraction,
  db: DB,
): Promise<void> {
  const parts = interaction.customId.split(":");
  if (parts[0] !== "ticket") return;
  const action = parts[1];
  const arg = parts[2];

  // abertura pelo painel
  if (action === "open") {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const guild = interaction.guild;
    if (!guild) {
      await interaction.editReply({ embeds: [embed("❌ Erro", "Este recurso só funciona em servidores.", 0xed4245)] } as never);
      return;
    }
    const result = await openTicket(interaction.client, db, guild, interaction.user, arg);
    if (result.ok) {
      await interaction.editReply({
        embeds: [
          embed(
            "🎫 Ticket aberto",
            `Seu atendimento foi criado: **#${result.channelName ?? "ticket"}**.\nNossa equipe responderá por lá.\n\n_Esta mensagem some em 30 segundos._`,
            0x57f287,
          ),
        ],
      } as never);
      // Aviso temporário: some após 30 segundos.
      scheduleEphemeralDeletion(interaction, 30_000);
    } else {
      await interaction.editReply({
        embeds: [embed("❌ Não foi possível abrir o ticket", result.error ?? "Erro desconhecido.", 0xed4245)],
      } as never);
    }
    return;
  }

  const ticket = getTicketByChannel(db, interaction.channelId);
  if (!ticket) {
    await interaction.reply({ content: "Este canal não está vinculado a um ticket.", flags: MessageFlags.Ephemeral });
    return;
  }
  const member = interaction.member as GuildMember | null;
  const staff = isTicketStaff(db, member, interaction.user.id);
  const isOwner = ticket.user_id === interaction.user.id;

  if (action === "claim") {
    if (!staff) {
      await interaction.reply({ content: "⛔ Apenas a equipe de suporte pode assumir tickets.", flags: MessageFlags.Ephemeral });
      return;
    }
    const result = claimTicketAsStaff(db, ticket.id, interaction.user.id, isAdmin(db, contextFrom(interaction)));
    if (!result.ok) {
      await interaction.reply({ content: `⛔ ${result.error}`, flags: MessageFlags.Ephemeral });
      return;
    }
    await refreshControlMessage(interaction.channel as TextChannel, db, ticket.id);
    await interaction.reply({ embeds: [embed("🙋 Ticket assumido", `Atendimento assumido por <@${interaction.user.id}>.`, 0x57f287)] });
    return;
  }

  if (action === "close") {
    if (!staff && !isOwner) {
      await interaction.reply({ content: "⛔ Sem permissão para fechar este ticket.", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.showModal(
      modal(`ticket:modal:close:${ticket.id}`, "Fechar ticket", [
        input("motivo", "Motivo do encerramento (opcional)", { paragraph: true, max: 500 }),
      ]),
    );
    return;
  }

  if (action === "notify") {
    if (!staff) {
      await interaction.reply({ content: "⛔ Apenas a equipe pode notificar.", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.showModal(
      modal(`ticket:modal:notify:${ticket.id}`, "Notificar usuário", [
        input("texto", "Mensagem para o usuário", { required: true, paragraph: true, max: 1000 }),
      ]),
    );
    return;
  }

  if (action === "add" || action === "remove") {
    if (!staff) {
      await interaction.reply({ content: "⛔ Apenas a equipe pode gerenciar membros.", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.showModal(
      modal(`ticket:modal:${action}:${ticket.id}`, action === "add" ? "Adicionar membro" : "Remover membro", [
        input("membro", "ID ou menção do membro", { required: true, max: 30 }),
      ]),
    );
    return;
  }

  if (action === "reopen") {
    if (!staff && !isOwner) {
      await interaction.reply({ content: "⛔ Sem permissão.", flags: MessageFlags.Ephemeral });
      return;
    }
    const result = await reopenTicket(interaction.client, db, ticket.id, interaction.user.id);
    await interaction.reply({
      embeds: [embed(result.ok ? "🔓 Ticket reaberto" : "❌ Falha ao reabrir", result.error ?? "Pode continuar o atendimento.", result.ok ? 0x57f287 : 0xed4245)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === "booster") {
    if (!isOwner) {
      await interaction.reply({ content: "⛔ Apenas o dono do ticket pode solicitar o benefício.", flags: MessageFlags.Ephemeral });
      return;
    }
    const guild = interaction.guild;
    if (!guild || !member) return;
    const result = await requestBoosterBenefit(db, guild, member, ticket);
    if (!result.ok) {
      await interaction.reply({ embeds: [embed("❌ Benefício indisponível", result.error ?? "erro", 0xed4245)], flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.reply({
      embeds: [embed("🚀 Solicitação de Booster", "Sua solicitação foi registrada. A equipe vai analisar e confirmar. Aguarde neste ticket!")],
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`ticket:bapprove:${result.redemptionId}`).setLabel("Aprovar benefício").setEmoji("✅").setStyle(ButtonStyle.Success),
          new ButtonBuilder().setCustomId(`ticket:bdeny:${result.redemptionId}`).setLabel("Negar").setEmoji("✖️").setStyle(ButtonStyle.Danger),
        ),
      ],
    });
    return;
  }

  if (action === "bapprove" || action === "bdeny") {
    if (!staff) {
      await interaction.reply({ content: "⛔ Apenas a equipe pode decidir.", flags: MessageFlags.Ephemeral });
      return;
    }
    const redemptionId = Number(arg);
    if (action === "bapprove") {
      const result = await approveBoosterBenefit(interaction.client, db, redemptionId, interaction.user.id);
      await interaction.reply({
        embeds: [
          embed(
            result.ok ? "✅ Benefício aprovado" : "❌ Falha ao aprovar",
            result.ok ? "A key foi enviada na DM do membro." : result.error ?? "erro",
            result.ok ? 0x57f287 : 0xed4245,
          ),
        ],
      });
    } else {
      const result = denyBoosterBenefit(db, redemptionId, interaction.user.id);
      await interaction.reply({
        embeds: [embed(result.ok ? "✖️ Benefício negado" : "❌ Falha", result.error ?? "Solicitação negada.", result.ok ? GRAY : 0xed4245)],
      });
    }
    return;
  }
}

// ============================================================
// MODAIS DO TICKET
// ============================================================

export async function handleTicketModal(interaction: ModalSubmitInteraction, db: DB): Promise<void> {
  const parts = interaction.customId.split(":");
  if (parts[0] !== "ticket" || parts[1] !== "modal") return;
  const action = parts[2];
  const ticketId = Number(parts[3]);
  const ticket = getTicket(db, ticketId);
  if (!ticket) {
    await ephemeralReply(interaction, { embeds: [embed("❌ Ticket não encontrado", "O registro não existe mais.", 0xed4245)] });
    return;
  }
  const member = interaction.member as GuildMember | null;
  const staff = isTicketStaff(db, member, interaction.user.id);
  const isOwner = ticket.user_id === interaction.user.id;
  const channel = interaction.channel as TextChannel | null;

  if (action === "close") {
    if (!staff && !isOwner) {
      await ephemeralReply(interaction, { embeds: [embed("⛔ Sem permissão", "", 0xed4245)] });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const reason = interaction.fields.getTextInputValue("motivo").trim() || "Não informado";
    const result = await closeTicket(interaction.client, db, ticketId, interaction.user.id, reason);
    await interaction.editReply({
      embeds: [
        embed(
          result.ok ? "🔒 Ticket encerrado" : "❌ Falha ao encerrar",
          result.ok
            ? `Ticket encerrado. Transcript com ${result.messageCount ?? 0} mensagem(ns) salvo nos logs.\nO canal será excluído conforme o tempo configurado.`
            : result.error ?? "erro",
          result.ok ? GRAY : 0xed4245,
        ),
      ],
    });
    return;
  }

  if (action === "notify") {
    if (!staff) return;
    const texto = interaction.fields.getTextInputValue("texto").trim();
    if (channel) await channel.send({ content: `🔔 <@${ticket.user_id}> ${texto.slice(0, 1500)}` }).catch(() => undefined);
    await ephemeralReply(interaction, { embeds: [embed("🔔 Notificação enviada", "O usuário foi avisado no ticket.", 0x57f287)] });
    return;
  }

  if (action === "add" || action === "remove") {
    if (!staff || !channel) return;
    const raw = interaction.fields.getTextInputValue("membro").trim();
    const memberId = raw.replace(/[^0-9]/g, "");
    if (!memberId) {
      await ephemeralReply(interaction, { embeds: [embed("❌ ID inválido", "Informe o ID ou mencione o membro.", 0xed4245)] });
      return;
    }
    const result =
      action === "add"
        ? await addTicketMember(channel, db, ticket, memberId, interaction.user.id)
        : await removeTicketMember(channel, db, ticket, memberId);
    await ephemeralReply(interaction, {
      embeds: [
        embed(
          result.ok ? (action === "add" ? "➕ Membro adicionado" : "➖ Membro removido") : "❌ Falha",
          result.ok ? `<@${memberId}>` : result.error ?? "erro",
          result.ok ? 0x57f287 : 0xed4245,
        ),
      ],
    });
    return;
  }
}

// ============================================================
// PAINEL ADMINISTRATIVO
// ============================================================

export function ticketAdminView(db: DB, notice?: string): Payload {
  const config = getTicketConfig(db);
  const open = listOpenTickets(db, 100).length;
  const redemptions = listBoosterRedemptions(db, 100);
  const delivered = redemptions.filter((r) => r.status === "delivered").length;
  const description = [
    notice ? `${notice}\n` : "",
    `**Sistema:** ${config.enabled ? "✅ ativado" : "❌ desativado"}`,
    `**Canal do painel:** ${config.panelChannelId ? `<#${config.panelChannelId}>` : "não configurado"}${config.panelMessageId ? ` • mensagem publicada ✅` : ""}`,
    `**Categoria dos tickets:** ${config.categoryId ? `<#${config.categoryId}>` : "não configurada"}`,
    `**Cargos de suporte:** ${config.staffRoleIds.length ? config.staffRoleIds.map((id) => `<@&${id}>`).join(" ") : "nenhum"}`,
    `**Canal de logs:** ${config.logChannelId ? `<#${config.logChannelId}>` : "não configurado"}`,
    `**Limite por usuário:** ${config.maxPerUser} • **Exclusão após fechar:** ${config.deleteSeconds}s • **Reabrir:** ${config.allowReopen ? "sim" : "não"}`,
    `**Booster:** ${config.boosterEnabled ? "✅" : "❌"} cargo ${config.boosterRoleId ? `<@&${config.boosterRoleId}>` : "—"} • variação ${config.boosterVariantId ?? "—"} • ${config.boosterDurationDays} dias`,
    "",
    `**📂 Tickets abertos:** ${open} • **🎁 Resgates Booster entregues:** ${delivered}`,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    embeds: [embed("🎫 SISTEMA DE TICKETS", description)],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:ticket:cfg").setLabel("⚙️ Configurações").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:ticket:roles").setLabel("🛡️ Cargos").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:ticket:msgs").setLabel("💬 Mensagens").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:ticket:booster").setLabel("🎁 Booster").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:ticket:publish").setLabel("📢 Publicar painel").setStyle(ButtonStyle.Success),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:ticket:active").setLabel("📂 Ativos").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:ticket:history").setLabel("🧾 Histórico").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:ticket:redemptions").setLabel("🎁 Resgates").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:ticket:toggle").setLabel(config.enabled ? "🔁 Desativar" : "🔁 Ativar").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function activeTicketsView(db: DB): Payload {
  const tickets = listOpenTickets(db, 25);
  const lines = tickets.length
    ? tickets.map(
        (t) =>
          `\`#${String(t.number).padStart(4, "0")}\` • <@${t.user_id}> • ${categoryLabel(t.category)} • atendente: ${t.claimed_by ? `<@${t.claimed_by}>` : "—"} • <#${t.channel_id}>`,
      )
    : ["Nenhum ticket aberto."];
  return {
    embeds: [embed("📂 Tickets ativos", lines.join("\n"))],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:ticket:admin").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function historyView(db: DB): Payload {
  const tickets = listTicketHistory(db, 20);
  const lines = tickets.length
    ? tickets.map(
        (t) =>
          `\`#${String(t.number).padStart(4, "0")}\` • <@${t.user_id}> • ${categoryLabel(t.category)} • ${t.status} • aberto ${formatDate(t.created_at)} • fechado ${formatDate(t.closed_at)}`,
      )
    : ["Nenhum ticket no histórico."];
  return {
    embeds: [embed("🧾 Histórico de tickets", lines.join("\n"))],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:ticket:admin").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function redemptionsView(db: DB): Payload {
  const rows = listBoosterRedemptions(db, 25);
  const lines = rows.length
    ? rows.map(
        (r) =>
          `\`#${r.id}\` • <@${r.user_id}> • ${r.status} • key ${r.key_id ? `#${r.key_id}` : "—"} • ${formatDate(r.created_at)}${r.error ? ` • ${r.error.slice(0, 80)}` : ""}`,
      )
    : ["Nenhum resgate de Booster."];
  return {
    embeds: [embed("🎁 Histórico de resgates Booster", lines.join("\n"))],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:ticket:admin").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

// ---------------------------- modais admin ----------------------------

function cfgModal(db: DB): ModalBuilder {
  const c = getTicketConfig(db);
  return modal("admin:modal:ticket-cfg", "Configurar tickets", [
    input("painel", "ID do canal do painel", { value: c.panelChannelId, max: 30 }),
    input("categoria", "ID da categoria dos tickets", { value: c.categoryId, max: 30 }),
    input("logs", "ID do canal de logs", { value: c.logChannelId, max: 30 }),
    input("limite", "Limite de tickets por usuário", { value: String(c.maxPerUser), max: 3 }),
    input("exclusao", "Segundos para excluir após fechar", { value: String(c.deleteSeconds), max: 6 }),
  ]);
}

function rolesModal(db: DB): ModalBuilder {
  const c = getTicketConfig(db);
  return modal("admin:modal:ticket-roles", "Cargos do sistema", [
    input("staff", "IDs dos cargos de suporte (vírgula)", { value: c.staffRoleIds.join(","), max: 400 }),
    input("booster", "ID do cargo de Booster", { value: c.boosterRoleId, max: 30 }),
  ]);
}

function msgsModal(db: DB): ModalBuilder {
  const c = getTicketConfig(db);
  return modal("admin:modal:ticket-msgs", "Mensagens dos tickets", [
    input("abertura", "Mensagem de abertura ({cliente})", { value: c.openMessage, paragraph: true, max: 2000 }),
    input("encerramento", "Mensagem de encerramento", { value: c.closeMessage, paragraph: true, max: 1000 }),
  ]);
}

function boosterModal(db: DB): ModalBuilder {
  const c = getTicketConfig(db);
  return modal("admin:modal:ticket-booster", "Benefício Booster", [
    input("variacao", "ID da variação de key do benefício", { value: c.boosterVariantId ? String(c.boosterVariantId) : "", max: 10 }),
    input("duracao", "Duração do benefício (dias)", { value: String(c.boosterDurationDays), max: 4 }),
    input("ativo", "Ativado (1/0)", { value: c.boosterEnabled ? "1" : "0", max: 1 }),
  ]);
}

// ---------------------------- componentes admin ----------------------------

export async function handleTicketAdminComponent(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  db: DB,
): Promise<void> {
  const parts = interaction.customId.split(":");
  const action = parts[2];
  if (action === "admin") {
    await respond(interaction, ticketAdminView(db));
    return;
  }
  if (action === "cfg") {
    await interaction.showModal(cfgModal(db));
    return;
  }
  if (action === "roles") {
    await interaction.showModal(rolesModal(db));
    return;
  }
  if (action === "msgs") {
    await interaction.showModal(msgsModal(db));
    return;
  }
  if (action === "booster") {
    await interaction.showModal(boosterModal(db));
    return;
  }
  if (action === "toggle") {
    const config = getTicketConfig(db);
    setSetting(db, "tickets_enabled", config.enabled ? "0" : "1");
    addAdminLog(db, interaction.user.id, "tickets_toggle", config.enabled ? "disabled" : "enabled");
    await respond(interaction, ticketAdminView(db, config.enabled ? "⏸️ Sistema desativado." : "✅ Sistema ativado."));
    return;
  }
  if (action === "publish") {
    await interaction.deferUpdate();
    const result = await publishTicketPanel(interaction.client, db);
    addAdminLog(db, interaction.user.id, "tickets_publish", result.ok ? (result.action ?? "ok") : `erro: ${result.error}`);
    const notice = result.ok
      ? result.action === "edited"
        ? "✅ Painel existente atualizado (sem duplicar)."
        : "✅ Painel publicado."
      : `❌ ${result.error}`;
    await interaction.editReply(ticketAdminView(db, notice) as never);
    return;
  }
  if (action === "active") {
    await respond(interaction, activeTicketsView(db));
    return;
  }
  if (action === "history") {
    await respond(interaction, historyView(db));
    return;
  }
  if (action === "redemptions") {
    await respond(interaction, redemptionsView(db));
    return;
  }
}

export async function handleTicketAdminModal(interaction: ModalSubmitInteraction, db: DB): Promise<void> {
  const customId = interaction.customId;
  const replyView = async (notice: string) => {
    await interaction.reply({ ...ticketAdminView(db, notice), flags: MessageFlags.Ephemeral } as never);
  };

  if (customId.startsWith("admin:modal:ticket-cfg")) {
    const panel = interaction.fields.getTextInputValue("painel").trim();
    const category = interaction.fields.getTextInputValue("categoria").trim();
    const logs = interaction.fields.getTextInputValue("logs").trim();
    const limit = Number(interaction.fields.getTextInputValue("limite").trim());
    const deletion = Number(interaction.fields.getTextInputValue("exclusao").trim());
    if (panel && !/^\d{5,25}$/.test(panel)) return void replyView("❌ ID do canal do painel inválido.");
    if (category && !/^\d{5,25}$/.test(category)) return void replyView("❌ ID da categoria inválido.");
    if (logs && !/^\d{5,25}$/.test(logs)) return void replyView("❌ ID do canal de logs inválido.");
    if (panel) setSetting(db, "tickets_panel_channel_id", panel);
    if (category) setSetting(db, "tickets_category_id", category);
    if (logs) setSetting(db, "tickets_log_channel_id", logs);
    if (Number.isInteger(limit) && limit >= 1 && limit <= 25) setSetting(db, "tickets_max_per_user", String(limit));
    if (Number.isInteger(deletion) && deletion >= 0 && deletion <= 604800) setSetting(db, "tickets_delete_seconds", String(deletion));
    addAdminLog(db, interaction.user.id, "tickets_settings", `panel=${panel} category=${category} logs=${logs} limit=${limit} deletion=${deletion}`);
    await replyView("💾 Configurações salvas.");
    return;
  }

  if (customId.startsWith("admin:modal:ticket-roles")) {
    const staffRaw = interaction.fields.getTextInputValue("staff").trim();
    const booster = interaction.fields.getTextInputValue("booster").trim();
    const staff = staffRaw
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^\d{5,25}$/.test(s));
    setSetting(db, "tickets_staff_role_ids", staff.join(","));
    if (booster) setSetting(db, "tickets_booster_role_id", booster);
    addAdminLog(db, interaction.user.id, "tickets_roles", `staff=${staff.length} booster=${booster}`);
    await replyView("💾 Cargos salvos.");
    return;
  }

  if (customId.startsWith("admin:modal:ticket-msgs")) {
    const opening = interaction.fields.getTextInputValue("abertura").trim();
    const closing = interaction.fields.getTextInputValue("encerramento").trim();
    if (opening) setSetting(db, "tickets_open_message", opening);
    if (closing) setSetting(db, "tickets_close_message", closing);
    addAdminLog(db, interaction.user.id, "tickets_messages", "updated");
    await replyView("💾 Mensagens salvas.");
    return;
  }

  if (customId.startsWith("admin:modal:ticket-booster")) {
    const variant = Number(interaction.fields.getTextInputValue("variacao").trim());
    const duration = Number(interaction.fields.getTextInputValue("duracao").trim());
    const active = interaction.fields.getTextInputValue("ativo").trim();
    if (Number.isInteger(variant) && variant > 0) setSetting(db, "tickets_booster_variant_id", String(variant));
    if (Number.isInteger(duration) && duration >= 1 && duration <= 3650) setSetting(db, "tickets_booster_duration_days", String(duration));
    if (active === "1" || active === "0") setSetting(db, "tickets_booster_enabled", active);
    addAdminLog(db, interaction.user.id, "tickets_booster", `variant=${variant} duration=${duration} active=${active}`);
    await replyView("💾 Configurações do Booster salvas.");
    return;
  }
}
