import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type GuildMember,
  type ModalSubmitInteraction,
} from "discord.js";
import type { DB } from "../../db/index";
import { setSetting } from "../../db/repositories/settings";
import { addAdminLog } from "../../db/repositories/logs";
import {
  applyVerificationRoles,
  buildVerificationPanel,
  consumeChallenge,
  createChallenge,
  deleteWelcomeMessage,
  getRateLimit,
  getVerificationConfig,
  getVerificationStats,
  peekChallenge,
  publishVerificationMessage,
  recordVerificationAttempt,
} from "../../services/verification-service";
import { sendLog } from "../../services/log-service";
import { logger } from "../../logger";

interface Payload {
  embeds: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder>[];
}

const COLOR = 0x5865f2;

// ============================================================
// FLUXO DO MEMBRO
// ============================================================

export async function handleVerificationComponent(
  interaction: ButtonInteraction,
  db: DB,
): Promise<void> {
  if (interaction.customId !== "verify:start") return;

  const config = getVerificationConfig(db);
  if (!config.enabled) {
    await interaction.reply({
      embeds: [new EmbedBuilder().setTitle("⚠️ Verificação indisponível").setDescription("O sistema de verificação está desativado no momento.").setColor(0xed4245)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const member = interaction.member as GuildMember | null;
  if (member && config.verifiedRoleId && member.roles.cache.has(config.verifiedRoleId)) {
    await interaction.reply({
      embeds: [new EmbedBuilder().setTitle("✅ Você já está verificado").setDescription("Nenhum cargo será adicionado novamente.").setColor(0x57f287)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildId = interaction.guildId ?? "dm";
  const rate = getRateLimit(db, guildId, interaction.user.id);
  if (rate.limited) {
    recordVerificationAttempt(db, guildId, interaction.user.id, "blocked");
    await sendLog(interaction.client, db, "verification_failed", "Tentativa bloqueada por excesso de erros.", [
      { name: "Usuario", value: `<@${interaction.user.id}>`, inline: true },
    ]);
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("🚫 Muitas tentativas")
          .setDescription(`Aguarde ${rate.windowMinutes} minutos e tente novamente.`)
          .setColor(0xed4245),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const challenge = createChallenge(interaction.user.id, guildId);
  const modal = new ModalBuilder()
    .setCustomId(`verify:modal:${challenge.id}`)
    .setTitle("Verificação")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        new TextInputBuilder()
          .setCustomId("codigo")
          .setLabel(`Digite o código: ${challenge.answer}`)
          .setStyle(TextInputStyle.Short)
          .setRequired(true)
          .setMinLength(6)
          .setMaxLength(6)
          .setPlaceholder("Ex.: A7K2QP"),
      ),
    );
  await interaction.showModal(modal);
}

export async function handleVerificationModal(
  interaction: ModalSubmitInteraction,
  db: DB,
): Promise<void> {
  const parts = interaction.customId.split(":");
  if (parts[0] !== "verify" || parts[1] !== "modal") return;
  const challengeId = parts[2];

  const challenge = peekChallenge(challengeId, interaction.user.id);
  if (!challenge) {
    await interaction.reply({
      embeds: [new EmbedBuilder().setTitle("⌛ Desafio expirado").setDescription("Clique em **Verificar** novamente.").setColor(0xed4245)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  const guildId = interaction.guildId ?? challenge.guildId;
  const answer = interaction.fields.getTextInputValue("codigo").trim().toUpperCase();
  consumeChallenge(challengeId);

  if (answer !== challenge.answer) {
    recordVerificationAttempt(db, guildId, interaction.user.id, "failed");
    const rate = getRateLimit(db, guildId, interaction.user.id);
    await sendLog(interaction.client, db, "verification_failed", "Código de verificação incorreto.", [
      { name: "Usuario", value: `<@${interaction.user.id}>`, inline: true },
    ]);
    await interaction.reply({
      embeds: [
        new EmbedBuilder()
          .setTitle("❌ Código incorreto")
          .setDescription(
            rate.limited
              ? `Muitas tentativas. Aguarde ${rate.windowMinutes} minutos.`
              : `Tentativas restantes: **${Math.max(0, rate.max - rate.attempts)}**. Clique em verificar novamente.`,
          )
          .setColor(0xed4245),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const member = interaction.member as GuildMember | null;
  if (!member) {
    await interaction.editReply({
      embeds: [new EmbedBuilder().setTitle("❌ Erro").setDescription("Não foi possível identificar seu membro no servidor.").setColor(0xed4245)],
    });
    return;
  }

  const result = await applyVerificationRoles(member, db);
  if (!result.ok) {
    logger.warn(`Falha na verificacao de ${member.id}: ${result.error}`);
    await sendLog(interaction.client, db, "system_error", "Falha ao aplicar cargos de verificação.", [
      { name: "Usuario", value: `<@${member.id}>`, inline: true },
      { name: "Erro", value: (result.error ?? "desconhecido").slice(0, 500), inline: false },
    ]);
    await interaction.editReply({
      embeds: [
        new EmbedBuilder()
          .setTitle("⚠️ Quase lá")
          .setDescription(`Não foi possível concluir a verificação: ${result.error}\nAvise um administrador.`)
          .setColor(0xfee75c),
      ],
    });
    return;
  }

  recordVerificationAttempt(db, guildId, member.id, "success");
  // Acesso concedido: remove a mensagem de boas-vindas daquele membro.
  await deleteWelcomeMessage(interaction.client, db, member.guild.id, member.id);
  await sendLog(interaction.client, db, "member_verified", "Membro verificado com sucesso.", [
    { name: "Usuario", value: `<@${member.id}>`, inline: true },
    { name: "Cargo verificado", value: result.verifiedAdded ? "adicionado" : "já possuía", inline: true },
    { name: "Visitante", value: result.visitorRemoved ? "removido" : "não possuía", inline: true },
  ]);
  const config = getVerificationConfig(db);
  await interaction.editReply({
    embeds: [
      new EmbedBuilder()
        .setTitle("✅ Verificação concluída")
        .setDescription(config.successMessage.slice(0, 4000))
        .setColor(0x57f287),
    ],
  });
}

// ============================================================
// PAINEL ADMINISTRATIVO
// ============================================================

function roleOrDash(id: string | null): string {
  return id ? `<@&${id}>` : "não configurado";
}

function channelOrDash(id: string | null): string {
  return id ? `<#${id}>` : "não configurado";
}

export function verificationAdminView(db: DB, notice?: string): Payload {
  const config = getVerificationConfig(db);
  const stats = getVerificationStats(db);
  const description = [
    notice ? `${notice}\n` : "",
    `**Status:** ${config.enabled ? "✅ ativado" : "❌ desativado"}`,
    `**Canal de verificação:** ${channelOrDash(config.channelId)}`,
    `**Cargo de visitante:** ${roleOrDash(config.visitorRoleId)}`,
    `**Cargo de verificado:** ${roleOrDash(config.verifiedRoleId)}`,
    `**Mensagem publicada:** ${config.messageId ? `✅ sim (${config.messageId})` : "❌ não"}`,
    "",
    `**Título:** ${config.title}`,
    `**Descrição:** ${config.description.slice(0, 150)}`,
    `**Cor:** #${config.color.toString(16).padStart(6, "0").toUpperCase()} • **Imagem:** ${config.imageUrl ?? "—"}`,
    `**Botão:** ${config.buttonText}`,
    `**Boas-vindas:** ${config.welcomeMessage.slice(0, 120)}`,
    `**Sucesso:** ${config.successMessage.slice(0, 120)}`,
    `**Limite de tentativas:** ${config.maxAttempts} em ${config.windowMinutes} minuto(s)`,
    "",
    `**📊 Verificados:** ${stats.uniqueVerified} único(s) • ${stats.success} sucesso(s) • ${stats.failed} falha(s) • ${stats.blocked} bloqueio(s)`,
    "",
    "_Canais restritos: conceda acesso apenas aos cargos de verificado (e remova de @everyone/visitante)._",
  ]
    .filter(Boolean)
    .join("\n");

  return {
    embeds: [new EmbedBuilder().setTitle("🛡️ Sistema de Verificação").setDescription(description.slice(0, 4000)).setColor(COLOR).setTimestamp(new Date())],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:verify:cfg").setLabel("⚙️ Configurações").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:verify:look").setLabel("🎨 Aparência").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:verify:msgs").setLabel("💬 Mensagens").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:verify:toggle").setLabel(config.enabled ? "🔁 Desativar" : "🔁 Ativar").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:verify:stats").setLabel("📊 Estatísticas").setStyle(ButtonStyle.Secondary),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:verify:publish").setLabel(config.messageId ? "📢 Atualizar mensagem" : "📢 Publicar mensagem").setStyle(ButtonStyle.Success),
        new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function statsView(db: DB): Payload {
  const stats = getVerificationStats(db);
  return {
    embeds: [
      new EmbedBuilder()
        .setTitle("📊 Estatísticas de verificação")
        .setDescription(
          `**Membros verificados (únicos):** ${stats.uniqueVerified}\n**Verificações com sucesso:** ${stats.success}\n**Códigos errados:** ${stats.failed}\n**Tentativas bloqueadas:** ${stats.blocked}`,
        )
        .setColor(COLOR),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:verify:view").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

async function respond(
  interaction: ButtonInteraction,
  payload: Payload,
): Promise<void> {
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await interaction.update(payload as never);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral } as never);
  }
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

function configModal(db: DB): ModalBuilder {
  const c = getVerificationConfig(db);
  return modal("admin:modal:verify-cfg", "Configurações da verificação", [
    input("canal", "ID do canal de verificação", { value: c.channelId, max: 30 }),
    input("visitante", "ID do cargo visitante (0 remove)", { value: c.visitorRoleId, max: 30 }),
    input("verificado", "ID do cargo verificado", { value: c.verifiedRoleId, max: 30 }),
  ]);
}

function lookModal(db: DB): ModalBuilder {
  const c = getVerificationConfig(db);
  return modal("admin:modal:verify-look", "Aparência da verificação", [
    input("titulo", "Título", { value: c.title, max: 256 }),
    input("descricao", "Descrição", { value: c.description, paragraph: true, max: 4000 }),
    input("cor", "Cor hex (ex: #57F287)", { value: `#${c.color.toString(16).padStart(6, "0")}`, max: 7 }),
    input("imagem", "URL da imagem (vazio remove)", { value: c.imageUrl, max: 300 }),
    input("botao", "Texto do botão", { value: c.buttonText, max: 80 }),
  ]);
}

function msgsModal(db: DB): ModalBuilder {
  const c = getVerificationConfig(db);
  return modal("admin:modal:verify-msgs", "Mensagens e limites", [
    input("boas-vindas", "Boas-vindas ({cliente}/{servidor})", { value: c.welcomeMessage, paragraph: true, max: 1000 }),
    input("sucesso", "Mensagem de sucesso", { value: c.successMessage, paragraph: true, max: 1000 }),
    input("max", "Máximo de tentativas", { value: String(c.maxAttempts), max: 3 }),
    input("janela", "Janela em minutos", { value: String(c.windowMinutes), max: 4 }),
  ]);
}

export async function handleVerificationAdminComponent(
  interaction: ButtonInteraction,
  db: DB,
): Promise<void> {
  const action = interaction.customId.split(":")[2];
  if (action === "view") {
    await respond(interaction, verificationAdminView(db));
    return;
  }
  if (action === "cfg") {
    await interaction.showModal(configModal(db));
    return;
  }
  if (action === "look") {
    await interaction.showModal(lookModal(db));
    return;
  }
  if (action === "msgs") {
    await interaction.showModal(msgsModal(db));
    return;
  }
  if (action === "toggle") {
    const c = getVerificationConfig(db);
    setSetting(db, "verification_enabled", c.enabled ? "0" : "1");
    addAdminLog(db, interaction.user.id, "verification_toggle", c.enabled ? "disabled" : "enabled");
    await respond(interaction, verificationAdminView(db, c.enabled ? "⏸️ Sistema desativado." : "✅ Sistema ativado."));
    return;
  }
  if (action === "stats") {
    await respond(interaction, statsView(db));
    return;
  }
  if (action === "publish") {
    await interaction.deferUpdate();
    const result = await publishVerificationMessage(interaction.client, db);
    addAdminLog(db, interaction.user.id, "verification_publish", result.ok ? (result.action ?? "ok") : `erro: ${result.error}`);
    const notice = result.ok
      ? result.action === "edited"
        ? "✅ Mensagem existente atualizada (sem duplicar)."
        : "✅ Mensagem publicada."
      : `❌ ${result.error}`;
    await interaction.editReply(verificationAdminView(db, notice) as never);
    return;
  }
}

function parseId(value: string): string | null | undefined {
  const v = value.trim();
  if (!v) return undefined; // manter como está
  if (v === "0") return null; // limpar
  if (!/^\d{5,25}$/.test(v)) return undefined;
  return v;
}

export async function handleVerificationAdminModal(
  interaction: ModalSubmitInteraction,
  db: DB,
): Promise<void> {
  const action = interaction.customId.split(":")[2];

  if (action === "verify-cfg") {
    const channel = parseId(interaction.fields.getTextInputValue("canal"));
    const visitor = parseId(interaction.fields.getTextInputValue("visitante"));
    const verified = parseId(interaction.fields.getTextInputValue("verificado"));
    if (channel !== undefined) setSetting(db, "verification_channel_id", channel ?? "");
    if (visitor !== undefined) setSetting(db, "verification_visitor_role_id", visitor ?? "");
    if (verified !== undefined) setSetting(db, "verification_verified_role_id", verified ?? "");
    addAdminLog(db, interaction.user.id, "verification_config", `channel=${channel ?? "-"} visitor=${visitor ?? "-"} verified=${verified ?? "-"}`);
    await interaction.reply({ ...verificationAdminView(db, "💾 Configurações salvas."), flags: MessageFlags.Ephemeral } as never);
    return;
  }

  if (action === "verify-look") {
    setSetting(db, "verification_title", interaction.fields.getTextInputValue("titulo").trim() || "✅ Verificação");
    setSetting(db, "verification_description", interaction.fields.getTextInputValue("descricao"));
    const color = interaction.fields.getTextInputValue("cor").trim();
    if (/^#?[0-9a-fA-F]{6}$/.test(color)) setSetting(db, "verification_color", color.startsWith("#") ? color : `#${color}`);
    setSetting(db, "verification_image_url", interaction.fields.getTextInputValue("imagem").trim());
    setSetting(db, "verification_button_text", interaction.fields.getTextInputValue("botao").trim() || "✅ Verificar minha conta");
    addAdminLog(db, interaction.user.id, "verification_look", "appearance updated");
    await interaction.reply({ ...verificationAdminView(db, "💾 Aparência salva."), flags: MessageFlags.Ephemeral } as never);
    return;
  }

  if (action === "verify-msgs") {
    setSetting(db, "verification_welcome_message", interaction.fields.getTextInputValue("boas-vindas").trim() || "👋 Bem-vindo(a), {cliente}!");
    setSetting(db, "verification_success_message", interaction.fields.getTextInputValue("sucesso").trim() || "Verificação concluída!");
    const max = Number(interaction.fields.getTextInputValue("max").trim());
    const windowMinutes = Number(interaction.fields.getTextInputValue("janela").trim());
    if (Number.isInteger(max) && max >= 1 && max <= 20) setSetting(db, "verification_captcha_max_attempts", String(max));
    if (Number.isInteger(windowMinutes) && windowMinutes >= 1 && windowMinutes <= 1440) setSetting(db, "verification_captcha_window_minutes", String(windowMinutes));
    addAdminLog(db, interaction.user.id, "verification_messages", "messages updated");
    await interaction.reply({ ...verificationAdminView(db, "💾 Mensagens salvas."), flags: MessageFlags.Ephemeral } as never);
    return;
  }
}

/** Util para o preview do painel: monta o payload publico atual. */
export function verificationPreview(db: DB): Payload {
  const panel = buildVerificationPanel(db);
  return { embeds: panel.embeds, components: panel.components };
}
