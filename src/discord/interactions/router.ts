import { MessageFlags, type Interaction } from "discord.js";
import type { DB } from "../../db/index";
import { getUser, upsertUser } from "../../db/repositories/users";
import { logger } from "../../logger";
import { errorEmbed } from "../ui/embeds";
import { handleAdminCommand, handleAdminComponent, handleAdminModal } from "./admin";
import { handleMyOrdersCommand, handleStoreCommand, handleStoreComponent, handleCustomComponent } from "./store";
import { handleVerificationComponent, handleVerificationModal } from "./verification";
import { handleCartComponent } from "./cart";
import { handleTicketComponent, handleTicketModal } from "./tickets";

export async function handleInteraction(interaction: Interaction, db: DB): Promise<void> {
  try {
    if (interaction.isChatInputCommand()) {
      const isNewUser = interaction.commandName === "loja" && !getUser(db, interaction.user.id);
      upsertUser(db, interaction.user.id, interaction.user.username);
      switch (interaction.commandName) {
        case "loja":
          return await handleStoreCommand(interaction, db, isNewUser);
        case "meus-pedidos":
          return await handleMyOrdersCommand(interaction, db);
        default:
          return await handleAdminCommand(interaction, db);
      }
    }
    if (interaction.isButton() || interaction.isStringSelectMenu()) {
      if (interaction.isButton() && interaction.customId.startsWith("verify:")) return await handleVerificationComponent(interaction, db);
      if (interaction.isButton() && interaction.customId.startsWith("cart:")) return await handleCartComponent(interaction, db);
      if (interaction.isButton() && interaction.customId.startsWith("ticket:")) return await handleTicketComponent(interaction, db);
      if (interaction.isButton() && interaction.customId.startsWith("custom:")) return await handleCustomComponent(interaction, db);
      if (interaction.customId.startsWith("store:")) return await handleStoreComponent(interaction, db);
      if (interaction.customId.startsWith("admin:")) return await handleAdminComponent(interaction, db);
      return;
    }
    if (interaction.isModalSubmit()) {
      if (interaction.customId.startsWith("verify:")) return await handleVerificationModal(interaction, db);
      if (interaction.customId.startsWith("ticket:")) return await handleTicketModal(interaction, db);
      if (interaction.customId.startsWith("admin:")) return await handleAdminModal(interaction, db);
      return;
    }
  } catch (err) {
    logger.error("Erro ao processar interacao", err);
    try {
      if (interaction.isRepliable()) {
        const payload = {
          embeds: [errorEmbed("Ocorreu um erro inesperado. Tente novamente.")],
          flags: MessageFlags.Ephemeral as never,
        };
        if (interaction.deferred || interaction.replied) await interaction.followUp(payload);
        else await interaction.reply(payload);
      }
    } catch (replyErr) {
      logger.warn("Falha ao responder erro da interacao", replyErr);
    }
  }
}
