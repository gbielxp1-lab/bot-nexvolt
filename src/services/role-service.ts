import type { Client, Guild, GuildMember, Role } from "discord.js";
import type { DB } from "../db/index";
import { getOrderById } from "../db/repositories/orders";
import { getVariant } from "../db/repositories/products";
import { getSettingBool } from "../db/repositories/settings";
import { getRoleAssignmentByOrder, createRoleAssignment, listExpiredRoleAssignments, markRoleRemoved } from "../db/repositories/roles";
import { getConfig } from "../config";
import { logger } from "../logger";
import { addDaysIso } from "../utils/time";
import { sendLog } from "./log-service";

export interface RoleOutcome {
  ok: boolean;
  skipped?: boolean;
  error?: string;
  roleId?: string;
}

/**
 * Adiciona o cargo configurado para a variacao comprada.
 * Idempotente: uma unica atribuicao por pedido.
 */
export async function assignRoleForOrder(
  client: Client,
  db: DB,
  orderId: number,
): Promise<RoleOutcome> {
  const order = getOrderById(db, orderId);
  if (!order) return { ok: false, error: "Pedido nao encontrado." };
  const variant = getVariant(db, order.variant_id);
  if (!variant?.role_id) return { ok: true, skipped: true };
  if (getRoleAssignmentByOrder(db, orderId)) return { ok: true, skipped: true, roleId: variant.role_id };

  const config = getConfig();
  const guildId = order.guild_id ?? config.discordGuildId;
  if (!guildId) return { ok: false, error: "Servidor (guild) do pedido desconhecido." };

  try {
    const guild: Guild = client.guilds.cache.get(guildId) ?? (await client.guilds.fetch(guildId));
    const member: GuildMember = await guild.members.fetch(order.user_id).catch(() => {
      throw new Error("Membro nao encontrado no servidor.");
    });
    const role = guild.roles.cache.get(variant.role_id) ?? (await guild.roles.fetch(variant.role_id));
    if (!role) throw new Error("Cargo configurado nao existe mais.");
    await member.roles.add(role, `Compra ${order.public_id}`);

    let expiresAt: string | null = null;
    if (getSettingBool(db, "role_expiry_enabled")) {
      const days = variant.role_expires_days ?? variant.duration_days;
      if (days && days > 0) expiresAt = addDaysIso(days);
    }
    createRoleAssignment(db, {
      orderId,
      guildId,
      userId: order.user_id,
      roleId: variant.role_id,
      expiresAt,
    });
    await sendLog(client, db, "role_added", `Cargo <@&${variant.role_id}> adicionado.`, [
      { name: "Usuario", value: `<@${order.user_id}>`, inline: true },
      { name: "Pedido", value: order.public_id, inline: true },
      { name: "Expira em", value: expiresAt ? new Date(expiresAt).toLocaleString("pt-BR") : "Nunca", inline: true },
    ]);
    return { ok: true, roleId: variant.role_id };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn(`Falha ao adicionar cargo do pedido ${order.public_id}: ${message}`);
    return { ok: false, error: message };
  }
}

/** Remove cargos expirados (se a validade opcional estiver habilitada). */
export async function removeExpiredRoles(client: Client, db: DB): Promise<number> {
  const expired = listExpiredRoleAssignments(db);
  let removed = 0;
  for (const assignment of expired) {
    try {
      const guild = client.guilds.cache.get(assignment.guild_id) ?? (await client.guilds.fetch(assignment.guild_id));
      const member = await guild.members.fetch(assignment.user_id).catch(() => null);
      if (member) {
        await member.roles.remove(assignment.role_id, "Validade do cargo expirada");
      }
      markRoleRemoved(db, assignment.id);
      removed++;
      await sendLog(client, db, "role_removed", `Cargo <@&${assignment.role_id}> removido por expiracao.`, [
        { name: "Usuario", value: `<@${assignment.user_id}>`, inline: true },
      ]);
    } catch (err) {
      logger.warn(`Falha ao remover cargo expirado ${assignment.id}`, err);
    }
  }
  return removed;
}
