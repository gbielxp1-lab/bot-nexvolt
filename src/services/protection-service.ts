import {
  EmbedBuilder,
  PermissionFlagsBits,
  type Client,
  type DMChannel,
  type Guild,
  type GuildMember,
  type Message,
  type TextChannel,
  type ThreadChannel,
} from "discord.js";
import type { DB } from "../db/index";
import { getSetting, getSettingBool, getSettingNumber } from "../db/repositories/settings";
import {
  createIncident,
  getIncident,
  getProtectionStats,
  hasLinkGuardMessage,
  hasMessageIncident,
  hasRecentIncident,
  recordLinkGuardAction,
  updateIncidentBan,
  updateIncidentCleanup,
  updateIncidentNotice,
  type CleanupStatus,
} from "../db/repositories/protection";
import { formatDate } from "../utils/time";
import { logger } from "../logger";

// ---------------------------- configuracao ----------------------------

export interface ProtectionConfig {
  enabled: boolean;
  channelId: string | null;
  roleIds: string[];
  logChannelId: string | null;
}

export function getProtectionConfig(db: DB): ProtectionConfig {
  return {
    enabled: getSettingBool(db, "protection_enabled"),
    channelId: getSetting(db, "protection_channel_id") || null,
    roleIds: (getSetting(db, "protection_role_ids") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    logChannelId: getSetting(db, "protection_log_channel_id") || getSetting(db, "log_channel_id") || null,
  };
}

// ---------------------------- checagens ----------------------------

export interface ProtectionDecision {
  trigger: boolean;
  reason?: string;
}

/** Ignora bots, webhooks, o proprio bot, administradores/dono e cargos protegidos. */
export function isProtectedMember(
  member: GuildMember,
  roleIds: string[],
): { protected: boolean; reason?: string } {
  if (member.user.bot) return { protected: true, reason: "bot" };
  if (member.id === member.guild.ownerId) return { protected: true, reason: "dono do servidor" };
  if (member.permissions.has(PermissionFlagsBits.Administrator)) {
    return { protected: true, reason: "administrador" };
  }
  for (const roleId of roleIds) {
    if (roleId && member.roles.cache.has(roleId)) return { protected: true, reason: "cargo protegido" };
  }
  return { protected: false };
}

/**
 * O canal-armadilha e suas threads (publicas/privadas) contam como area de
 * protecao. Mensagens de GIF, sticker ou embed (sem texto) tambem passam aqui:
 * o critero e o envio de QUALQUER mensagem, nao o conteudo.
 */
export function isTrapChannel(message: Message, config: ProtectionConfig): boolean {
  if (!config.channelId) return false;
  if (message.channelId === config.channelId) return true;
  const channel = message.channel;
  return Boolean(
    channel && channel.isThread?.() && (channel as ThreadChannel).parentId === config.channelId,
  );
}

export function shouldTriggerProtection(
  message: Message,
  config: ProtectionConfig,
  selfId: string | undefined,
): ProtectionDecision {
  if (!config.enabled || !config.channelId) return { trigger: false, reason: "desativado" };
  if (!isTrapChannel(message, config)) return { trigger: false, reason: "outro canal" };
  if (message.author.id === selfId) return { trigger: false, reason: "proprio bot" };
  if (message.author.bot || message.webhookId) return { trigger: false, reason: "bot/webhook" };
  if (!message.member) return { trigger: false, reason: "sem membro" };
  const check = isProtectedMember(message.member, config.roleIds);
  if (check.protected) return { trigger: false, reason: check.reason };
  return { trigger: true };
}

// ---------------------------- embeds ----------------------------

const COLOR_DANGER = 0xed4245;
const COLOR_PARTIAL = 0xfee75c;
const COLOR_OK = 0x57f287;

function cleanupLabel(status: CleanupStatus | undefined): string {
  switch (status) {
    case "running":
      return "🔄 Em andamento";
    case "completed":
      return "✅ Concluída";
    case "partial":
      return "⚠️ Parcial (alguns canais falharam)";
    case "failed":
      return "❌ Falhou";
    default:
      return "🕓 Iniciando";
  }
}

export function buildNoticeEmbed(input: {
  userId: string;
  userTag: string | null;
  banStatus: "pending" | "banned" | "failed";
  banError: string | null;
  cleanupStatus?: CleanupStatus;
  cleanup?: { found: number; deleted: number; failed: number; channelsFailed: number } | null;
}): EmbedBuilder {
  const punishment =
    input.banStatus === "pending"
      ? "⏳ Processando..."
      : input.banStatus === "banned"
        ? "Banimento permanente"
        : "❌ Banimento não aplicado (falhou)";
  const embed = new EmbedBuilder()
    .setTitle("🛡️ Proteção Nextvolt — Banimento Automático")
    .setColor(input.banStatus === "banned" ? COLOR_DANGER : COLOR_PARTIAL)
    .addFields(
      { name: "Usuário", value: input.userTag ? `${input.userTag}` : `<@${input.userId}>`, inline: true },
      { name: "ID", value: input.userId, inline: true },
      { name: "Motivo", value: "Envio de mensagem no canal restrito de proteção.", inline: false },
      { name: "Punição", value: punishment, inline: true },
      {
        name: "Limpeza",
        value: input.cleanup
          ? `${cleanupLabel(input.cleanupStatus)} • ${input.cleanup.deleted} excluída(s) de ${input.cleanup.found} encontrada(s)${input.cleanup.failed ? ` • ${input.cleanup.failed} falha(s)` : ""}${input.cleanup.channelsFailed ? ` • ${input.cleanup.channelsFailed} canal(is) com falha` : ""}`
          : "🔄 Processo de remoção das mensagens iniciado.",
        inline: false,
      },
    )
    .setFooter({ text: "Nextvolt • Proteção de contas" })
    .setTimestamp(new Date());
  return embed;
}

function buildIncidentLogEmbed(input: {
  userId: string;
  userTag: string | null;
  channelId: string;
  createdAt: string;
  banned: boolean;
  banError: string | null;
  found: number;
  deleted: number;
  failed: number;
  channelsFailed: string[];
  cleanupStatus: CleanupStatus;
}): EmbedBuilder {
  const color =
    !input.banned || input.cleanupStatus === "failed"
      ? COLOR_DANGER
      : input.cleanupStatus === "partial"
        ? COLOR_PARTIAL
        : COLOR_OK;
  return new EmbedBuilder()
    .setTitle("🚨 Proteção de contas • ocorrência")
    .setColor(color)
    .addFields(
      { name: "Usuário", value: `${input.userTag ?? "?"} (<@${input.userId}>)`, inline: true },
      { name: "ID", value: input.userId, inline: true },
      { name: "Canal", value: `<#${input.channelId}>`, inline: true },
      { name: "Data", value: formatDate(input.createdAt), inline: true },
      { name: "Motivo", value: "Mensagem no canal restrito de proteção.", inline: false },
      { name: "Banimento", value: input.banned ? "✅ Aplicado" : `❌ Falhou${input.banError ? `: ${input.banError.slice(0, 200)}` : ""}`, inline: true },
      { name: "Limpeza", value: cleanupLabel(input.cleanupStatus), inline: true },
      { name: "Encontradas", value: String(input.found), inline: true },
      { name: "Excluídas", value: String(input.deleted), inline: true },
      { name: "Não excluídas", value: String(input.failed), inline: true },
      {
        name: "Canais com falha",
        value: input.channelsFailed.length ? input.channelsFailed.slice(0, 10).join("\n").slice(0, 1000) : "—",
        inline: false,
      },
    )
    .setTimestamp(new Date());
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

async function sendProtectionDM(
  dmChannel: DMChannel | null,
  message: Message,
): Promise<Message | null> {
  if (!dmChannel) return null;
  try {
    return await dmChannel.send({
      embeds: [
        buildNoticeEmbed({
          userId: message.author.id,
          userTag: message.author.tag ?? message.author.username,
          banStatus: "pending",
          banError: null,
        }),
      ],
    });
  } catch (err) {
    logger.warn("Falha ao enviar aviso por DM", err);
    return null;
  }
}

async function sendIncidentLog(client: Client, db: DB, incidentId: number): Promise<void> {
  const config = getProtectionConfig(db);
  const incident = getIncident(db, incidentId);
  if (!incident || !config.logChannelId) return;
  const channel = await fetchTextChannel(client, config.logChannelId);
  if (!channel) return;
  let channelsFailed: string[] = [];
  try {
    channelsFailed = JSON.parse(incident.channels_failed) as string[];
  } catch {
    channelsFailed = [];
  }
  try {
    await channel.send({
      embeds: [
        buildIncidentLogEmbed({
          userId: incident.user_id,
          userTag: incident.user_tag,
          channelId: incident.channel_id,
          createdAt: incident.created_at,
          banned: incident.ban_status === "banned",
          banError: incident.ban_error,
          found: incident.messages_found,
          deleted: incident.messages_deleted,
          failed: incident.messages_failed,
          channelsFailed,
          cleanupStatus: incident.cleanup_status,
        }),
      ],
    });
  } catch (err) {
    logger.warn("Falha ao enviar log de protecao", err);
  }
}

// ---------------------------- limpeza de mensagens ----------------------------

export interface CleanupChannelFailure {
  channelId: string;
  channelName: string;
  error: string;
}

export interface CleanupResult {
  found: number;
  deleted: number;
  failed: number;
  channelsChecked: number;
  channelsFailed: CleanupChannelFailure[];
  status: "completed" | "partial" | "failed";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Percorre canais de texto e threads acessiveis, paginando o historico e
 * apagando apenas mensagens do usuario. Erros em um canal nao interrompem
 * os demais; o resultado reflete o que realmente aconteceu.
 */
export async function cleanupUserMessages(
  client: Client,
  guild: Guild,
  userId: string,
): Promise<CleanupResult> {
  const result: CleanupResult = {
    found: 0,
    deleted: 0,
    failed: 0,
    channelsChecked: 0,
    channelsFailed: [],
    status: "completed",
  };

  // canais em cache + threads ativas
  const channels = [...guild.channels.cache.values()];
  try {
    const active = await guild.channels.fetchActiveThreads();
    for (const thread of active.threads.values()) {
      if (!channels.some((c) => c.id === thread.id)) channels.push(thread);
    }
  } catch {
    // sem permissao para listar threads: segue com o que esta em cache
  }

  const me = guild.members.me;
  for (const channel of channels) {
    if (!channel.isTextBased()) continue;
    if (!("messages" in channel)) continue;

    const perms = me && "permissionsFor" in channel ? channel.permissionsFor(me) : null;
    if (perms && (!perms.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.ReadMessageHistory))) {
      result.channelsFailed.push({
        channelId: channel.id,
        channelName: channel.name ?? channel.id,
        error: "sem permissão para ver/ler mensagens",
      });
      continue;
    }

    result.channelsChecked++;
    try {
      let before: string | undefined;
      for (;;) {
        const batch = await channel.messages.fetch({ limit: 100, before });
        if (batch.size === 0) break;
        for (const msg of batch.values()) {
          if (msg.author.id !== userId) continue;
          result.found++;
          try {
            await msg.delete();
            result.deleted++;
          } catch {
            result.failed++;
          }
        }
        before = batch.last()?.id;
        if (batch.size < 100 || !before) break;
        await sleep(250); // respiro entre paginas (rate limit)
      }
    } catch (err) {
      result.channelsFailed.push({
        channelId: channel.id,
        channelName: channel.name ?? channel.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (result.channelsFailed.length === 0) result.status = "completed";
  else if (result.channelsChecked > 0 && result.channelsFailed.length >= result.channelsChecked && result.deleted === 0) {
    result.status = "failed";
  } else {
    result.status = "partial";
  }
  return result;
}

async function runCleanupInBackground(
  client: Client,
  db: DB,
  guild: Guild,
  userId: string,
  incidentId: number,
  notice: { channelId: string; messageId: string } | null,
): Promise<void> {
  try {
    updateIncidentCleanup(db, incidentId, { found: 0, deleted: 0, failed: 0, channelsFailed: [], status: "running" });
    const result = await cleanupUserMessages(client, guild, userId);
    updateIncidentCleanup(db, incidentId, {
      found: result.found,
      deleted: result.deleted,
      failed: result.failed,
      channelsFailed: result.channelsFailed.map((f) => `${f.channelName} (${f.channelId}): ${f.error}`),
      status: result.status,
    });
    logger.info(
      `[protecao] limpeza do usuario ${userId}: ${result.deleted}/${result.found} excluidas, ${result.failed} falhas, status=${result.status}`,
    );

    if (notice) {
      const channel = await fetchTextChannel(client, notice.channelId);
      const message = channel ? await channel.messages.fetch(notice.messageId).catch(() => null) : null;
      const incident = getIncident(db, incidentId);
      const banStatus =
        incident?.ban_status === "banned" ? "banned" : incident?.ban_status === "failed" ? "failed" : "pending";
      if (message) {
        await message
          .edit({
            embeds: [
              buildNoticeEmbed({
                userId,
                userTag: incident?.user_tag ?? null,
                banStatus,
                banError: incident?.ban_error ?? null,
                cleanupStatus: result.status,
                cleanup: {
                  found: result.found,
                  deleted: result.deleted,
                  failed: result.failed,
                  channelsFailed: result.channelsFailed.length,
                },
              }),
            ],
          })
          .catch(() => undefined);
      }
    }
    await sendIncidentLog(client, db, incidentId);
  } catch (err) {
    logger.error("Falha na limpeza de mensagens do usuario punido", err);
    try {
      updateIncidentCleanup(db, incidentId, { found: 0, deleted: 0, failed: 0, channelsFailed: ["erro inesperado na limpeza"], status: "failed" });
      await sendIncidentLog(client, db, incidentId);
    } catch {
      // nao derruba o bot
    }
  }
}

// ---------------------------- fluxo principal ----------------------------

const processing = new Set<string>();

export async function handleProtectionMessage(
  client: Client,
  db: DB,
  message: Message,
): Promise<void> {
  if (!message.inGuild()) return;
  const config = getProtectionConfig(db);
  if (!config.enabled || !isTrapChannel(message, config)) return;
  if (message.author.id === client.user?.id) return;

  // O canal armadilha fica SEMPRE limpo: apaga a mensagem imediatamente,
  // inclusive de membros protegidos (sem puni-los).
  await message.delete().catch((err) => logger.warn("Falha ao apagar mensagem de protecao", err));

  const decision = shouldTriggerProtection(message, config, client.user?.id);
  if (!decision.trigger) return;

  const guild = message.guild;
  const lockKey = `${guild.id}:${message.author.id}`;
  if (processing.has(lockKey)) return;
  const since = new Date(Date.now() - 10 * 60_000).toISOString();
  if (hasMessageIncident(db, message.id) || hasRecentIncident(db, guild.id, message.author.id, since)) {
    return;
  }

  processing.add(lockKey);
  try {
    // 1) registra a ocorrencia
    const incident = createIncident(db, {
      guildId: guild.id,
      userId: message.author.id,
      userTag: message.author.tag ?? message.author.username,
      channelId: message.channelId,
      messageId: message.id,
      reason: "Envio de mensagem no canal restrito de proteção",
    });

    // 2) abre a DM e envia o aviso ANTES do banimento: depois do ban o bot e o
    //    usuario nao compartilham mais servidor e o Discord recusa a DM.
    let dmChannel: DMChannel | null = null;
    let notice: Message | null = null;
    try {
      dmChannel = await message.author.createDM();
      notice = await sendProtectionDM(dmChannel, message);
    } catch (err) {
      logger.warn(`Nao foi possivel avisar ${message.author.id} por DM`, err);
    }

    // 3) banimento permanente
    let banned = false;
    let banError: string | null = null;
    try {
      await guild.members.ban(message.author.id, {
        reason: "Nextvolt: mensagem no canal de protecao",
      });
      banned = true;
    } catch (err) {
      banError = err instanceof Error ? err.message : String(err);
      logger.error(`Falha ao banir ${message.author.id}: ${banError}`);
    }
    updateIncidentBan(db, incident.id, banned ? "banned" : "failed", banError);

    // 4) atualiza a DM com o resultado real do banimento
    if (notice && dmChannel) {
      updateIncidentNotice(db, incident.id, dmChannel.id, notice.id);
      await notice
        .edit({
          embeds: [
            buildNoticeEmbed({
              userId: message.author.id,
              userTag: message.author.tag ?? message.author.username,
              banStatus: banned ? "banned" : "failed",
              banError,
              cleanupStatus: "running",
            }),
          ],
        })
        .catch((err) => logger.warn("Falha ao atualizar aviso na DM", err));
    }

    // 5) log da ocorrencia
    await sendIncidentLog(client, db, incident.id);

    // 6) limpeza em segundo plano (nao bloqueia o bot)
    void runCleanupInBackground(
      client,
      db,
      guild,
      message.author.id,
      incident.id,
      notice && dmChannel ? { channelId: dmChannel.id, messageId: notice.id } : null,
    );
  } finally {
    processing.delete(lockKey);
  }
}

// ---------------------------- castigo por link ----------------------------

export interface LinkGuardConfig {
  enabled: boolean;
  timeoutMinutes: number;
  roleIds: string[];
  logChannelId: string | null;
}

export function getLinkGuardConfig(db: DB): LinkGuardConfig {
  const protection = getProtectionConfig(db);
  return {
    enabled: getSettingBool(db, "linkguard_enabled"),
    timeoutMinutes: getSettingNumber(db, "linkguard_timeout_minutes", 60),
    roleIds: protection.roleIds,
    logChannelId: protection.logChannelId,
  };
}

const LINK_PATTERN =
  /(https?:\/\/[^\s<>]+|www\.[^\s<>]+\.[a-z]{2,}[^\s<>]*|discord(?:\.gg|\.com\/invite)\/[^\s<>]+)/i;

export function containsLink(content: string): boolean {
  return LINK_PATTERN.test(content);
}

async function sendLinkGuardLog(
  client: Client,
  db: DB,
  message: Message,
  config: LinkGuardConfig,
  applied: boolean,
  error: string | null,
  linkDeleted: boolean,
): Promise<void> {
  if (!config.logChannelId) return;
  const channel = await fetchTextChannel(client, config.logChannelId);
  if (!channel) return;
  const embed = new EmbedBuilder()
    .setTitle("🔗 Castigo por link")
    .setColor(applied ? 0xfee75c : 0xed4245)
    .addFields(
      { name: "Usuário", value: `${message.author.tag ?? message.author.username} (<@${message.author.id}>)`, inline: true },
      { name: "ID", value: message.author.id, inline: true },
      { name: "Canal", value: `<#${message.channelId}>`, inline: true },
      { name: "Castigo", value: applied ? `${config.timeoutMinutes} minuto(s)` : "❌ não aplicado", inline: true },
      { name: "Link excluído", value: linkDeleted ? "✅ sim" : "❌ não", inline: true },
      ...(error ? [{ name: "Erro", value: error.slice(0, 300), inline: false }] : []),
    )
    .setTimestamp(new Date());
  await channel.send({ embeds: [embed] }).catch((err) => logger.warn("Falha ao enviar log de link", err));
}

/**
 * Aplica castigo (timeout) a membros sem cargo protegido que enviarem links
 * em qualquer chat (exceto o canal-armadilha, que e tratado pelo banimento).
 */
export async function handleLinkGuardMessage(
  client: Client,
  db: DB,
  message: Message,
): Promise<void> {
  if (!message.inGuild()) return;
  const config = getLinkGuardConfig(db);
  if (!config.enabled) return;
  if (message.author.id === client.user?.id) return;
  if (message.author.bot || message.webhookId) return;
  if (isTrapChannel(message, getProtectionConfig(db))) return;
  if (!message.member) return;
  if (isProtectedMember(message.member, config.roleIds).protected) return;
  if (!containsLink(message.content ?? "")) return;
  if (hasLinkGuardMessage(db, message.id)) return;

  const timeoutMs = Math.max(1, config.timeoutMinutes) * 60_000;

  // 1) exclui a mensagem com o link (best-effort)
  let linkDeleted = false;
  try {
    await message.delete();
    linkDeleted = true;
  } catch (err) {
    logger.warn(`Falha ao excluir mensagem com link de ${message.author.id}`, err);
  }

  // 2) aplica o castigo (timeout)
  let applied = false;
  let error: string | null = null;
  try {
    await message.member.timeout(timeoutMs, "Nextvolt: envio de link");
    applied = true;
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
    logger.error(`Falha ao aplicar castigo por link em ${message.author.id}: ${error}`);
  }
  recordLinkGuardAction(db, {
    guildId: message.guild.id,
    userId: message.author.id,
    channelId: message.channelId,
    messageId: message.id,
    timeoutMinutes: config.timeoutMinutes,
    status: applied ? "applied" : "failed",
    error,
  });
  await sendLinkGuardLog(client, db, message, config, applied, error, linkDeleted);
}

/** Permissoes que o bot precisa para o sistema funcionar (guild-level). */export function checkProtectionPermissions(guild: Guild): string[] {
  const missing: string[] = [];
  const me = guild.members.me;
  if (!me) return ["Bot não encontrado no servidor"];
  const checks: Array<[bigint, string]> = [
    [PermissionFlagsBits.ViewChannel, "Ver Canais"],
    [PermissionFlagsBits.ReadMessageHistory, "Ler Histórico"],
    [PermissionFlagsBits.ManageMessages, "Gerenciar Mensagens"],
    [PermissionFlagsBits.BanMembers, "Banir Membros"],
    [PermissionFlagsBits.SendMessages, "Enviar Mensagens"],
    [PermissionFlagsBits.EmbedLinks, "Inserir Links"],
  ];
  for (const [bit, name] of checks) if (!me.permissions.has(bit)) missing.push(name);
  return missing;
}

export { getProtectionStats };
