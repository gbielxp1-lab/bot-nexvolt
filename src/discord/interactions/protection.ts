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
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { DB } from "../../db/index";
import { setSetting } from "../../db/repositories/settings";
import { addAdminLog } from "../../db/repositories/logs";
import {
  getIncident,
  getLinkGuardStats,
  getProtectionStats,
  listBannedUsers,
  listFailedIncidents,
  listIncidents,
  type ProtectionIncidentRow,
} from "../../db/repositories/protection";
import {
  checkProtectionPermissions,
  getLinkGuardConfig,
  getProtectionConfig,
} from "../../services/protection-service";
import { formatDate } from "../../utils/time";

interface Payload {
  embeds: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
}

const COLOR = 0x5865f2;

function embed(title: string, description: string, color = COLOR): EmbedBuilder {
  return new EmbedBuilder().setTitle(title).setDescription(description.slice(0, 4000)).setColor(color).setTimestamp(new Date());
}

function roleList(ids: string[]): string {
  return ids.length ? ids.map((id) => `<@&${id}>`).join(" ") : "nenhum";
}

function channelOrDash(id: string | null): string {
  return id ? `<#${id}>` : "não configurado";
}

// ---------------------------- views ----------------------------

export function protectionAdminView(db: DB, guild: Guild | null, notice?: string): Payload {
  const config = getProtectionConfig(db);
  const stats = getProtectionStats(db);
  const linkGuard = getLinkGuardConfig(db);
  const linkStats = getLinkGuardStats(db);
  const missing = guild ? checkProtectionPermissions(guild) : [];
  const description = [
    notice ? `${notice}\n` : "",
    `**Sistema:** ${config.enabled ? "✅ ativado" : "❌ desativado"}`,
    `**Canal de proteção:** ${channelOrDash(config.channelId)}`,
    `**Canal de logs:** ${channelOrDash(config.logChannelId)}`,
    `**Cargos protegidos:** ${roleList(config.roleIds)}`,
    "",
    "**Como funciona:** qualquer membro sem cargo protegido que enviar UMA mensagem no canal de proteção é banido permanentemente e tem suas mensagens limpas.",
    "Bots, webhooks, administradores, o dono do servidor e o próprio bot são ignorados automaticamente.",
    "",
    `**🔗 Castigo por link:** ${linkGuard.enabled ? `✅ ativo (${linkGuard.timeoutMinutes} min de timeout)` : "❌ desativado"} • aplicados: ${linkStats.applied} • falhas: ${linkStats.failed}`,
    "Membros sem cargo protegido que enviarem link em qualquer chat recebem timeout (exceto no canal-armadilha, onde há banimento).",
    "",
    `**📊 Ocorrências:** ${stats.total} • **Banidos:** ${stats.banned} • **Falhas de ban:** ${stats.banFailed} • **Limpezas parciais/falhas:** ${stats.cleanupPartial}`,
    missing.length ? `\n⚠️ **Permissões faltando para o bot:** ${missing.join(", ")}` : "\n✅ Permissões principais do bot OK.",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    embeds: [embed("🛡️ Proteção de Contas", description)],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:protect:cfg").setLabel("⚙️ Configurar").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:protect:history").setLabel("🧾 Histórico").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:protect:banned").setLabel("🔨 Banidos").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:protect:failures").setLabel("⚠️ Falhas").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:protect:toggle").setLabel(config.enabled ? "🔁 Desativar" : "🔁 Ativar").setStyle(ButtonStyle.Secondary),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:protect:link-toggle").setLabel(linkGuard.enabled ? "🔗 Link: ON" : "🔗 Link: OFF").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:protect:link-time").setLabel("⏱️ Tempo do castigo").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function historyView(db: DB): Payload {
  const incidents = listIncidents(db, 25);
  const lines = incidents.length
    ? incidents.map(
        (i) =>
          `\`#${i.id}\` • <@${i.user_id}> • ${i.ban_status === "banned" ? "🔨 banido" : i.ban_status === "failed" ? "❌ ban falhou" : "⏳"} • limpeza: ${i.cleanup_status} (${i.messages_deleted}/${i.messages_found}) • ${formatDate(i.created_at)}`,
      )
    : ["Nenhuma ocorrência registrada."];
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (incidents.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:protect:detail")
          .setPlaceholder("Ver detalhes de uma ocorrência")
          .addOptions(
            incidents.slice(0, 25).map((i) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(`Ocorrência #${i.id}`)
                .setValue(String(i.id))
                .setDescription(`${i.user_tag ?? i.user_id} • ${i.cleanup_status}`.slice(0, 100)),
            ),
          ),
      ),
    );
  }
  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("admin:protect:view").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
    ),
  );
  return { embeds: [embed("🧾 Histórico de ocorrências", lines.join("\n"))], components };
}

function incidentDetailView(db: DB, id: number): Payload {
  const incident = getIncident(db, id);
  if (!incident) return { embeds: [embed("❌ Ocorrência não encontrada", `#${id}`)] };
  let channelsFailed: string[] = [];
  try {
    channelsFailed = JSON.parse(incident.channels_failed) as string[];
  } catch {
    channelsFailed = [];
  }
  const lines = [
    `**Usuário:** ${incident.user_tag ?? "?"} (<@${incident.user_id}>)`,
    `**ID:** ${incident.user_id}`,
    `**Canal do gatilho:** <#${incident.channel_id}>`,
    `**Data:** ${formatDate(incident.created_at)}`,
    `**Motivo:** ${incident.reason}`,
    `**Banimento:** ${incident.ban_status === "banned" ? "✅ aplicado" : incident.ban_status === "failed" ? `❌ falhou${incident.ban_error ? `: ${incident.ban_error.slice(0, 300)}` : ""}` : "⏳ pendente"}`,
    `**Limpeza:** ${incident.cleanup_status} • encontradas ${incident.messages_found} • excluídas ${incident.messages_deleted} • não excluídas ${incident.messages_failed}`,
    `**Canais com falha (${channelsFailed.length}):** ${channelsFailed.length ? channelsFailed.slice(0, 10).join("\n").slice(0, 1000) : "—"}`,
    `**Finalizada em:** ${formatDate(incident.finished_at)}`,
  ];
  return {
    embeds: [embed(`🛡️ Ocorrência #${incident.id}`, lines.join("\n"))],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:protect:history").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function bannedView(db: DB): Payload {
  const rows = listBannedUsers(db, 25);
  const lines = rows.length
    ? rows.map((r) => `<@${r.user_id}> • ${r.user_tag ?? "?"} • banido em ${formatDate(r.created_at)} • limpeza: ${r.cleanup_status}`)
    : ["Nenhum usuário banido pelo sistema."];
  return {
    embeds: [embed("🔨 Usuários banidos pelo sistema", lines.join("\n"))],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:protect:view").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function failuresView(db: DB): Payload {
  const rows = listFailedIncidents(db, 25);
  const lines = rows.length
    ? rows.map(
        (r) =>
          `\`#${r.id}\` • <@${r.user_id}> • ban: ${r.ban_status}${r.ban_error ? ` (${r.ban_error.slice(0, 80)})` : ""} • limpeza: ${r.cleanup_status}`,
      )
    : ["Nenhuma falha registrada."];
  return {
    embeds: [embed("⚠️ Falhas registradas", lines.join("\n"))],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:protect:view").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

// ---------------------------- modais ----------------------------

function configModal(db: DB): ModalBuilder {
  const config = getProtectionConfig(db);
  const text = (id: string, label: string, value: string, max = 400) =>
    new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label.slice(0, 45))
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(max)
      .setValue(value.slice(0, max));
  return new ModalBuilder()
    .setCustomId("admin:modal:protect-cfg")
    .setTitle("Configurar proteção")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(text("canal", "ID do canal de proteção", config.channelId ?? "", 30)),
      new ActionRowBuilder<TextInputBuilder>().addComponents(text("logs", "ID do canal de logs", config.logChannelId ?? "", 30)),
      new ActionRowBuilder<TextInputBuilder>().addComponents(text("cargos", "IDs dos cargos protegidos (vírgula)", config.roleIds.join(","))),
      new ActionRowBuilder<TextInputBuilder>().addComponents(text("ativo", "Ativado (1/0)", config.enabled ? "1" : "0", 1)),
    );
}

function linkTimeModal(db: DB): ModalBuilder {
  const linkGuard = getLinkGuardConfig(db);
  return new ModalBuilder()
    .setCustomId("admin:modal:link-time")
    .setTitle("Tempo do castigo por link")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("minutos")
          .setLabel("Minutos de timeout (1 a 10080)")
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMaxLength(5)
          .setValue(String(linkGuard.timeoutMinutes)),
      ),
    );
}

// ---------------------------- handlers ----------------------------

async function respond(interaction: ButtonInteraction | StringSelectMenuInteraction, payload: Payload): Promise<void> {
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await interaction.update(payload as never);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral } as never);
  }
}

export async function handleProtectionAdminComponent(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  db: DB,
  guild: Guild | null,
): Promise<void> {
  const parts = interaction.customId.split(":");
  const action = parts[2];
  const arg = parts[3];

  if (action === "view") {
    await respond(interaction, protectionAdminView(db, guild));
    return;
  }
  if (action === "cfg") {
    await interaction.showModal(configModal(db));
    return;
  }
  if (action === "toggle") {
    const config = getProtectionConfig(db);
    setSetting(db, "protection_enabled", config.enabled ? "0" : "1");
    addAdminLog(db, interaction.user.id, "protection_toggle", config.enabled ? "disabled" : "enabled");
    await respond(interaction, protectionAdminView(db, guild, config.enabled ? "⏸️ Sistema desativado." : "✅ Sistema ativado."));
    return;
  }
  if (action === "history") {
    await respond(interaction, historyView(db));
    return;
  }
  if (action === "banned") {
    await respond(interaction, bannedView(db));
    return;
  }
  if (action === "failures") {
    await respond(interaction, failuresView(db));
    return;
  }
  if (action === "detail") {
    const id = interaction.isStringSelectMenu() ? Number(interaction.values[0]) : Number(arg);
    await respond(interaction, incidentDetailView(db, id));
    return;
  }
  if (action === "link-toggle") {
    const linkGuard = getLinkGuardConfig(db);
    setSetting(db, "linkguard_enabled", linkGuard.enabled ? "0" : "1");
    addAdminLog(db, interaction.user.id, "linkguard_toggle", linkGuard.enabled ? "disabled" : "enabled");
    await respond(
      interaction,
      protectionAdminView(db, guild, linkGuard.enabled ? "🔗 Castigo por link desativado." : "🔗 Castigo por link ativado."),
    );
    return;
  }
  if (action === "link-time") {
    await interaction.showModal(linkTimeModal(db));
    return;
  }
}

export async function handleProtectionAdminModal(
  interaction: ModalSubmitInteraction,
  db: DB,
): Promise<void> {
  if (interaction.customId.startsWith("admin:modal:link-time")) {
    const minutes = Number(interaction.fields.getTextInputValue("minutos").trim());
    if (Number.isInteger(minutes) && minutes >= 1 && minutes <= 10080) {
      setSetting(db, "linkguard_timeout_minutes", String(minutes));
    }
    addAdminLog(db, interaction.user.id, "linkguard_time", `minutes=${minutes}`);
    await interaction.reply({
      ...protectionAdminView(db, interaction.guild, "💾 Tempo do castigo salvo."),
      flags: MessageFlags.Ephemeral,
    } as never);
    return;
  }
  if (!interaction.customId.startsWith("admin:modal:protect-cfg")) return;
  const channel = interaction.fields.getTextInputValue("canal").trim();
  const logs = interaction.fields.getTextInputValue("logs").trim();
  const rolesRaw = interaction.fields.getTextInputValue("cargos").trim();
  const active = interaction.fields.getTextInputValue("ativo").trim();

  if (channel && !/^\d{5,25}$/.test(channel)) {
    await interaction.reply({ content: "❌ ID do canal de proteção inválido.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (logs && !/^\d{5,25}$/.test(logs)) {
    await interaction.reply({ content: "❌ ID do canal de logs inválido.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (channel) setSetting(db, "protection_channel_id", channel);
  if (logs) setSetting(db, "protection_log_channel_id", logs);
  const roles = rolesRaw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d{5,25}$/.test(s));
  setSetting(db, "protection_role_ids", roles.join(","));
  if (active === "1" || active === "0") setSetting(db, "protection_enabled", active);

  addAdminLog(db, interaction.user.id, "protection_settings", `channel=${channel} roles=${roles.length} enabled=${active}`);
  await interaction.reply({
    ...protectionAdminView(db, interaction.guild, "💾 Configurações salvas."),
    flags: MessageFlags.Ephemeral,
  } as never);
}

export type { ProtectionIncidentRow };
