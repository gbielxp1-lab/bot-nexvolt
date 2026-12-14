import type { GuildMember, ModalSubmitInteraction, PermissionsBitField, User } from "discord.js";
import { PermissionFlagsBits } from "discord.js";
import type { DB } from "../db/index";
import { getConfig } from "../config";
import { getSetting } from "../db/repositories/settings";

export interface AdminCheckContext {
  user: User;
  memberPermissions: Readonly<PermissionsBitField> | null;
  member: GuildMember | null;
}

export function isAdmin(db: DB, ctx: AdminCheckContext): boolean {
  if (getConfig().ownerIds.includes(ctx.user.id)) return true;
  const adminRoleId = getSetting(db, "admin_role_id");
  if (adminRoleId && ctx.member?.roles.cache.has(adminRoleId)) return true;
  if (ctx.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  return false;
}

export function contextFrom(interaction: {
  user: User;
  memberPermissions?: Readonly<PermissionsBitField> | null;
  member?: unknown;
} | ModalSubmitInteraction): AdminCheckContext {
  return {
    user: interaction.user,
    memberPermissions: interaction.memberPermissions ?? null,
    member: (interaction.member as GuildMember | null) ?? null,
  };
}
