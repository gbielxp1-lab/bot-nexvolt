import crypto from "node:crypto";
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  PermissionFlagsBits,
  type Client,
  type GuildMember,
  type TextChannel,
} from "discord.js";
import type { DB } from "../db/index";
import { get, run } from "../db/index";
import { getSetting, getSettingBool, getSettingNumber, setSetting } from "../db/repositories/settings";
import { parseColor, renderTemplate } from "./template-service";
import { sendLog } from "./log-service";
import {
  getPendingWelcomeMessage,
  markWelcomeDeleted,
  recordWelcomeMessage,
} from "../db/repositories/welcome-messages";
import { logger } from "../logger";

// ---------------------------- configuracao ----------------------------

export interface VerificationConfig {
  enabled: boolean;
  channelId: string | null;
  visitorRoleId: string | null;
  verifiedRoleId: string | null;
  messageId: string | null;
  messageChannelId: string | null;
  title: string;
  description: string;
  color: number;
  imageUrl: string | null;
  buttonText: string;
  successMessage: string;
  welcomeMessage: string;
  maxAttempts: number;
  windowMinutes: number;
}

export function getVerificationConfig(db: DB): VerificationConfig {
  return {
    enabled: getSettingBool(db, "verification_enabled"),
    channelId: getSetting(db, "verification_channel_id") || null,
    visitorRoleId: getSetting(db, "verification_visitor_role_id") || null,
    verifiedRoleId: getSetting(db, "verification_verified_role_id") || null,
    messageId: getSetting(db, "verification_message_id") || null,
    messageChannelId: getSetting(db, "verification_message_channel_id") || null,
    title: getSetting(db, "verification_title") ?? "✅ Verificação",
    description: getSetting(db, "verification_description") ?? "",
    color: parseColor(getSetting(db, "verification_color")),
    imageUrl: getSetting(db, "verification_image_url") || null,
    buttonText: getSetting(db, "verification_button_text") ?? "✅ Verificar minha conta",
    successMessage: getSetting(db, "verification_success_message") ?? "Verificação concluída!",
    welcomeMessage:
      getSetting(db, "verification_welcome_message") ?? "👋 Bem-vindo(a), {cliente}!",
    maxAttempts: getSettingNumber(db, "verification_captcha_max_attempts", 5),
    windowMinutes: getSettingNumber(db, "verification_captcha_window_minutes", 10),
  };
}

// ---------------------------- painel publico ----------------------------

export function buildVerificationPanel(db: DB): {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
} {
  const config = getVerificationConfig(db);
  const embed = new EmbedBuilder()
    .setTitle(config.title.slice(0, 256))
    .setDescription(config.description.slice(0, 4096) || " ")
    .setColor(config.color);
  if (config.imageUrl) embed.setImage(config.imageUrl);
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId("verify:start")
          .setLabel(config.buttonText.slice(0, 80))
          .setStyle(ButtonStyle.Success),
      ),
    ],
  };
}

async function fetchTextChannel(client: Client, channelId: string): Promise<TextChannel | null> {
  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel || !channel.isTextBased() || !("send" in channel)) return null;
    return channel as TextChannel;
  } catch {
    return null;
  }
}

export interface PublishResult {
  ok: boolean;
  action?: "created" | "edited";
  error?: string;
}

/**
 * Publica (ou atualiza no lugar) a mensagem de verificacao.
 * Nunca cria uma segunda copia: se a mensagem rastreada existe, ela e editada.
 */
export async function publishVerificationMessage(client: Client, db: DB): Promise<PublishResult> {
  const config = getVerificationConfig(db);
  if (!config.channelId) return { ok: false, error: "Configure o canal de verificação primeiro." };
  const channel = await fetchTextChannel(client, config.channelId);
  if (!channel) return { ok: false, error: "Canal de verificação inválido ou sem acesso." };

  const payload = buildVerificationPanel(db);

  if (config.messageId) {
    if (config.messageChannelId === config.channelId) {
      try {
        const message = await channel.messages.fetch(config.messageId);
        await message.edit(payload);
        return { ok: true, action: "edited" };
      } catch {
        // mensagem apagada: publica uma unica nova abaixo
      }
    } else if (config.messageChannelId) {
      // canal mudou: remove a mensagem antiga (somente a rastreada)
      const oldChannel = await fetchTextChannel(client, config.messageChannelId);
      const oldMessage = oldChannel
        ? await oldChannel.messages.fetch(config.messageId).catch(() => null)
        : null;
      if (oldMessage && (!client.user || oldMessage.author.id === client.user.id)) {
        await oldMessage.delete().catch(() => undefined);
      }
      setSetting(db, "verification_message_id", "");
      setSetting(db, "verification_message_channel_id", "");
    }
  }

  const sent = await channel.send(payload);
  setSetting(db, "verification_message_id", sent.id);
  setSetting(db, "verification_message_channel_id", config.channelId);
  return { ok: true, action: "created" };
}

// ---------------------------- CAPTCHA ----------------------------

interface Challenge {
  id: string;
  userId: string;
  guildId: string;
  answer: string;
  expiresAt: number;
}

const CHALLENGE_TTL_MS = 5 * 60_000;
const challenges = new Map<string, Challenge>();
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function randomCode(length = 6): string {
  const bytes = crypto.randomBytes(length);
  let out = "";
  for (const b of bytes) out += CODE_ALPHABET[b % CODE_ALPHABET.length];
  return out;
}

export function createChallenge(userId: string, guildId: string): Challenge {
  const now = Date.now();
  for (const [id, c] of challenges) if (c.expiresAt < now) challenges.delete(id);
  const challenge: Challenge = {
    id: crypto.randomBytes(6).toString("hex"),
    userId,
    guildId,
    answer: randomCode(),
    expiresAt: now + CHALLENGE_TTL_MS,
  };
  challenges.set(challenge.id, challenge);
  return challenge;
}

/** Recupera o desafio (sem consumir). Retorna null se invalido/expirado/de outro usuario. */
export function peekChallenge(id: string, userId: string): Challenge | null {
  const c = challenges.get(id);
  if (!c || c.userId !== userId || c.expiresAt < Date.now()) return null;
  return c;
}

export function consumeChallenge(id: string): void {
  challenges.delete(id);
}

// ---------------------------- tentativas / rate limit ----------------------------

export function recordVerificationAttempt(
  db: DB,
  guildId: string,
  userId: string,
  status: "success" | "failed" | "blocked",
): void {
  run(
    db,
    "INSERT INTO verifications (guild_id, user_id, status, created_at) VALUES (?, ?, ?, ?)",
    guildId,
    userId,
    status,
    new Date().toISOString(),
  );
}

export function getRateLimit(
  db: DB,
  guildId: string,
  userId: string,
): { limited: boolean; attempts: number; max: number; windowMinutes: number } {
  const config = getVerificationConfig(db);
  const since = new Date(Date.now() - config.windowMinutes * 60_000).toISOString();
  const attempts = Number(
    get<{ n: number }>(
      db,
      "SELECT COUNT(*) AS n FROM verifications WHERE guild_id = ? AND user_id = ? AND status IN ('failed','blocked') AND created_at >= ?",
      guildId,
      userId,
      since,
    )?.n ?? 0,
  );
  return { limited: attempts >= config.maxAttempts, attempts, max: config.maxAttempts, windowMinutes: config.windowMinutes };
}

export interface VerificationStats {
  success: number;
  failed: number;
  blocked: number;
  uniqueVerified: number;
}

export function getVerificationStats(db: DB): VerificationStats {
  const byStatus = get<{ success: number; failed: number; blocked: number }>(
    db,
    `SELECT
       COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS success,
       COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed,
       COALESCE(SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END), 0) AS blocked
     FROM verifications`,
  );
  const unique = get<{ n: number }>(db, "SELECT COUNT(DISTINCT user_id) AS n FROM verifications WHERE status = 'success'");
  return {
    success: Number(byStatus?.success ?? 0),
    failed: Number(byStatus?.failed ?? 0),
    blocked: Number(byStatus?.blocked ?? 0),
    uniqueVerified: Number(unique?.n ?? 0),
  };
}

// ---------------------------- cargos ----------------------------

export interface RoleResult {
  ok: boolean;
  error?: string;
  visitorRemoved?: boolean;
  verifiedAdded?: boolean;
}

/** Remove o cargo de visitante e entrega o de verificado (sem duplicar). */
export async function applyVerificationRoles(
  member: GuildMember,
  db: DB,
): Promise<RoleResult> {
  const config = getVerificationConfig(db);
  if (!config.verifiedRoleId) {
    return { ok: false, error: "Cargo de verificado não configurado." };
  }
  const me =
    member.guild.members.me ?? (await member.guild.members.fetchMe().catch(() => null));
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    return { ok: false, error: "O bot não tem a permissão Gerenciar Cargos." };
  }
  const verifiedRole = member.guild.roles.cache.get(config.verifiedRoleId) ?? (await member.guild.roles.fetch(config.verifiedRoleId).catch(() => null));
  if (!verifiedRole) return { ok: false, error: "O cargo de verificado não existe mais no servidor." };
  if (me.roles.highest.comparePositionTo(verifiedRole) <= 0) {
    return { ok: false, error: "O cargo do bot precisa estar ACIMA do cargo de verificado." };
  }

  let visitorRemoved = false;
  if (config.visitorRoleId && member.roles.cache.has(config.visitorRoleId)) {
    try {
      const visitorRole = member.guild.roles.cache.get(config.visitorRoleId) ?? (await member.guild.roles.fetch(config.visitorRoleId).catch(() => null));
      if (visitorRole && me.roles.highest.comparePositionTo(visitorRole) > 0) {
        await member.roles.remove(visitorRole, "Verificacao concluida");
        visitorRemoved = true;
      }
    } catch (err) {
      logger.warn("Falha ao remover cargo de visitante", err);
    }
  }

  let verifiedAdded = false;
  if (!member.roles.cache.has(verifiedRole.id)) {
    try {
      await member.roles.add(verifiedRole, "Verificacao concluida");
      verifiedAdded = true;
    } catch (err) {
      return { ok: false, error: `Não foi possível adicionar o cargo: ${err instanceof Error ? err.message : String(err)}`, visitorRemoved };
    }
  }
  return { ok: true, visitorRemoved, verifiedAdded };
}

// ---------------------------- entrada de membros ----------------------------

export async function handleMemberJoin(
  client: Client,
  db: DB,
  member: GuildMember,
): Promise<void> {
  if (member.user.bot) return;
  const config = getVerificationConfig(db);
  if (!config.enabled) return;

  if (config.visitorRoleId) {
    try {
      const role = member.guild.roles.cache.get(config.visitorRoleId) ?? (await member.guild.roles.fetch(config.visitorRoleId).catch(() => null));
      if (!role) {
        logger.warn(`Cargo de visitante ${config.visitorRoleId} nao existe mais no servidor.`);
      } else {
        const me = member.guild.members.me ?? (await member.guild.members.fetchMe().catch(() => null));
        if (!me) {
          logger.warn("Nao foi possivel obter o membro do bot no servidor para atribuir o cargo de visitante.");
        } else if (me.roles.highest.comparePositionTo(role) <= 0) {
          logger.error(`Nao consigo atribuir o cargo "${role.name}": ele esta acima/igual ao cargo mais alto do bot ("${me.roles.highest.name}").`);
          await sendLog(client, db, "system_error", "Cargo de visitante nao atribuido por hierarquia de cargos.", [
            { name: "Cargo visitante", value: `<@&${role.id}>`, inline: true },
            { name: "Cargo do bot", value: `<@&${me.roles.highest.id}>`, inline: true },
          ]);
        } else if (!member.roles.cache.has(role.id)) {
          await member.roles.add(role, "Entrada no servidor");
          logger.info(`Cargo de visitante atribuido para ${member.id}.`);
        }
      }
    } catch (err) {
      logger.warn(`Falha ao adicionar cargo de visitante para ${member.id}`, err);
      await sendLog(client, db, "system_error", "Falha ao atribuir cargo de visitante.", [
        { name: "Membro", value: `<@${member.id}>`, inline: true },
        { name: "Erro", value: (err instanceof Error ? err.message : String(err)).slice(0, 500) },
      ]);
    }
  }

  if (config.channelId) {
    const channel = await fetchTextChannel(client, config.channelId);
    if (channel) {
      const description = renderTemplate(config.welcomeMessage, {
        cliente: `<@${member.id}>`,
        servidor: member.guild.name,
      });
      const embed = new EmbedBuilder()
        .setTitle("👋 Novo membro")
        .setDescription(description.slice(0, 4096))
        .setColor(config.color)
        .setThumbnail(member.user.displayAvatarURL())
        .setTimestamp(new Date());
      const sent = await channel.send({ embeds: [embed] }).catch((err) => {
        logger.warn("Falha ao enviar boas-vindas", err);
        return null;
      });
      if (sent) {
        const welcomeRowId = recordWelcomeMessage(db, member.guild.id, member.id, channel.id, sent.id);
        // Mensagem de novo membro e temporaria: some em 5 segundos.
        const timer = setTimeout(() => {
          void (async () => {
            try {
              await sent.delete();
            } catch {
              // ja apagada ou sem permissao: segue o fluxo
            }
            markWelcomeDeleted(db, welcomeRowId);
          })();
        }, 5_000);
        timer.unref?.();
      }
    }
  }

  await sendLog(client, db, "member_joined", "Novo membro entrou no servidor.", [
    { name: "Usuario", value: `<@${member.id}>`, inline: true },
  ]);
}

/**
 * Exclui a mensagem de boas-vindas do membro que acabou de se verificar.
 * Best-effort: nunca interrompe a verificacao.
 */
export async function deleteWelcomeMessage(
  client: Client,
  db: DB,
  guildId: string,
  userId: string,
): Promise<boolean> {
  const row = getPendingWelcomeMessage(db, guildId, userId);
  if (!row) return false;
  try {
    const channel = await client.channels.fetch(row.channel_id).catch(() => null);
    if (!channel || !channel.isTextBased() || !("messages" in channel)) {
      markWelcomeDeleted(db, row.id);
      return false;
    }
    const message = await (channel as TextChannel).messages.fetch(row.message_id).catch(() => null);
    if (!message) {
      // ja foi excluida antes: nada a fazer
      markWelcomeDeleted(db, row.id);
      return false;
    }
    if (client.user && message.author.id !== client.user.id) {
      logger.warn("Boas-vindas nao pertence ao bot; exclusao ignorada.");
      markWelcomeDeleted(db, row.id);
      return false;
    }
    await message.delete();
    markWelcomeDeleted(db, row.id);
    return true;
  } catch (err) {
    logger.warn("Falha ao excluir mensagem de boas-vindas", err);
    return false;
  }
}
