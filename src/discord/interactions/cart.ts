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
  type ModalSubmitInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { DB } from "../../db/index";
import { getConfig } from "../../config";
import { formatDate } from "../../utils/time";
import { getOrderById, getOrderByPublicId, cancelOrder } from "../../db/repositories/orders";
import { getCartByChannel, getCartById, listActiveCarts, listCartHistory, countCarts } from "../../db/repositories/carts";
import { setSetting } from "../../db/repositories/settings";
import { addAdminLog } from "../../db/repositories/logs";
import { confirmPayment } from "../../services/payment-service";
import { deliverOrder } from "../../services/delivery-service";
import { getPayment } from "../../services/mercadopago";
import { closeCartManually, getCartConfig, syncCartForOrder } from "../../services/cart-service";
import { contextFrom, isAdmin } from "../permissions";
import { logger } from "../../logger";

type CartInteraction = ButtonInteraction | StringSelectMenuInteraction;

interface Payload {
  embeds: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
}

// ============================================================
// BOTOES DO CLIENTE (dentro do carrinho)
// ============================================================

export async function handleCartComponent(
  interaction: ButtonInteraction,
  db: DB,
): Promise<void> {
  const parts = interaction.customId.split(":");
  const action = parts[1];
  const publicId = parts[2];
  const order = getOrderByPublicId(db, publicId);
  if (!order) {
    await interaction.reply({
      content: "❌ Pedido não encontrado.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const cart = getCartByChannel(db, interaction.channelId);
  const isOwner = cart?.user_id === interaction.user.id || order.user_id === interaction.user.id;
  const admin = isAdmin(db, contextFrom(interaction));
  if (!isOwner && !admin) {
    await interaction.reply({
      content: "⛔ Este carrinho não pertence a você.",
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === "copy") {
    if (!order.pix_code) {
      await interaction.reply({ content: "Código Pix indisponível.", flags: MessageFlags.Ephemeral });
      return;
    }
    await interaction.reply({
      content: `**Pix copia e cola:**\n\`\`\`\n${order.pix_code}\n\`\`\``,
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (action === "check") {
    await interaction.deferUpdate();
    const config = getConfig();
    if (config.mpAccessToken && order.mp_payment_id) {
      try {
        const payment = await getPayment(config.mpAccessToken, order.mp_payment_id);
        const result = confirmPayment(db, payment);
        if (result.confirmed && result.orderId) {
          await deliverOrder(interaction.client, db, result.orderId);
        }
      } catch (err) {
        logger.error("Falha ao verificar pagamento do carrinho", err);
        await interaction.followUp({
          content: "⚠️ Não foi possível consultar o pagamento agora. Tente novamente.",
          flags: MessageFlags.Ephemeral,
        });
      }
    }
    await syncCartForOrder(interaction.client, db, order.id);
    return;
  }

  if (action === "cancel") {
    await interaction.deferUpdate();
    cancelOrder(db, order.id);
    await syncCartForOrder(interaction.client, db, order.id);
    return;
  }

  if (action === "retry") {
    await interaction.deferUpdate();
    const outcome = await deliverOrder(interaction.client, db, order.id);
    await interaction.followUp({
      content: outcome.ok ? "✅ Key enviada na sua DM." : `⚠️ Falha ao enviar a DM: ${outcome.error ?? "erro desconhecido"}`,
      flags: MessageFlags.Ephemeral,
    });
    await syncCartForOrder(interaction.client, db, order.id);
    return;
  }
}

// ============================================================
// PAINEL ADMINISTRATIVO
// ============================================================

export function cartAdminView(db: DB, notice?: string): Payload {
  const config = getCartConfig(db);
  const counts = countCarts(db);
  const description = [
    notice ? `${notice}\n` : "",
    `**Sistema:** ${config.enabled ? "✅ ativo" : "❌ desativado"}`,
    `**Categoria dos carrinhos:** ${config.categoryId ? `<#${config.categoryId}>` : "não configurada"}`,
    `**Exclusão automática:** ${config.autoDelete ? `✅ após ${config.deleteSeconds} segundo(s) do encerramento` : "❌ desativada"}`,
    `**Cargos com acesso:** ${config.adminRoleIds.length ? config.adminRoleIds.map((id) => `<@&${id}>`).join(" ") : "somente administradores do painel"}`,
    "",
    `**Carrinhos abertos:** ${counts.open} • **Aguardando exclusão:** ${counts.pendingDelete} • **Já excluídos:** ${counts.deleted}`,
  ]
    .filter(Boolean)
    .join("\n");
  return {
    embeds: [
      new EmbedBuilder()
        .setTitle("🛒 Gerenciamento de Carrinhos")
        .setDescription(description.slice(0, 4000))
        .setColor(0x5865f2)
        .setTimestamp(new Date()),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:cart:cfg").setLabel("⚙️ Configurar").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:cart:active").setLabel("📂 Carrinhos ativos").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:cart:history").setLabel("🧾 Histórico").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function activeCartsView(db: DB): Payload {
  const carts = listActiveCarts(db, 25);
  const lines = carts.length
    ? carts.map((c) => `\`#${c.id}\` • <@${c.user_id}> • <#${c.channel_id}> • pedido: ${c.order_id ? `#${c.order_id}` : "—"}`)
    : ["Nenhum carrinho aberto."];
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (carts.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:cart:view")
          .setPlaceholder("Abrir um carrinho")
          .addOptions(
            carts.map((c) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(`Carrinho #${c.id}`)
                .setValue(String(c.id))
                .setDescription(`Usuario ${c.user_id}`.slice(0, 100)),
            ),
          ),
      ),
    );
  }
  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("admin:cart:admin").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
    ),
  );
  return {
    embeds: [
      new EmbedBuilder()
        .setTitle("📂 Carrinhos ativos")
        .setDescription(lines.join("\n").slice(0, 4000))
        .setColor(0x5865f2),
    ],
    components,
  };
}

function cartDetailView(db: DB, cartId: number, notice?: string): Payload {
  const cart = getCartById(db, cartId);
  if (!cart) return cartAdminView(db, "❌ Carrinho não encontrado.");
  const order = cart.order_id ? getOrderById(db, cart.order_id) : undefined;
  const lines = [
    notice ? `${notice}\n` : "",
    `**Canal:** <#${cart.channel_id}>`,
    `**Cliente:** <@${cart.user_id}>`,
    `**Pedido:** ${order ? `\`${order.public_id}\` (${order.status})` : "—"}`,
    `**Status do carrinho:** ${cart.status}`,
    `**Criado em:** ${formatDate(cart.created_at)}`,
    `**Encerrado em:** ${formatDate(cart.closed_at)}`,
    `**Excluir em:** ${formatDate(cart.delete_at)}`,
    `**Excluído em:** ${formatDate(cart.deleted_at)}`,
  ];
  return {
    embeds: [
      new EmbedBuilder()
        .setTitle(`🛒 Carrinho #${cart.id}`)
        .setDescription(lines.filter(Boolean).join("\n"))
        .setColor(cart.deleted_at ? 0x9aa0a6 : cart.status === "open" ? 0x57f287 : 0xfee75c),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`admin:cart:close:${cart.id}`)
          .setLabel("🗑️ Encerrar agora")
          .setStyle(ButtonStyle.Danger)
          .setDisabled(Boolean(cart.deleted_at)),
        new ButtonBuilder().setCustomId("admin:cart:active").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function historyView(db: DB): Payload {
  const rows = listCartHistory(db, 15);
  const lines = rows.length
    ? rows.map(
        (c) =>
          `\`#${c.id}\` • <@${c.user_id}> • ${c.status}${c.deleted_at ? " • excluído" : c.delete_at ? ` • exclui ${formatDate(c.delete_at)}` : ""} • pedido ${c.order_id ? `#${c.order_id}` : "—"}`,
      )
    : ["Nenhum carrinho no histórico."];
  return {
    embeds: [
      new EmbedBuilder()
        .setTitle("🧾 Histórico de carrinhos")
        .setDescription(lines.join("\n").slice(0, 4000))
        .setColor(0x5865f2)
        .setFooter({ text: "Os pedidos e pagamentos permanecem salvos mesmo após a exclusão do canal." }),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:cart:admin").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

async function respond(interaction: CartInteraction, payload: Payload): Promise<void> {
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await interaction.update(payload as never);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral } as never);
  }
}

export async function handleCartAdminComponent(
  interaction: CartInteraction,
  db: DB,
): Promise<void> {
  const parts = interaction.customId.split(":");
  const action = parts[2];
  const arg = parts[3];

  if (action === "admin") {
    await respond(interaction, cartAdminView(db));
    return;
  }
  if (action === "cfg") {
    await interaction.showModal(cartConfigModal(db));
    return;
  }
  if (action === "active") {
    await respond(interaction, activeCartsView(db));
    return;
  }
  if (action === "view") {
    const id = interaction.isStringSelectMenu() ? Number(interaction.values[0]) : Number(arg);
    await respond(interaction, cartDetailView(db, id));
    return;
  }
  if (action === "history") {
    await respond(interaction, historyView(db));
    return;
  }
  if (action === "close" && arg) {
    await interaction.deferUpdate();
    const ok = await closeCartManually(interaction.client, db, Number(arg));
    addAdminLog(db, interaction.user.id, "cart_closed", `cart=${arg} ok=${ok}`);
    await interaction.editReply(
      cartDetailView(db, Number(arg), ok ? "🗑️ Carrinho encerrado e canal excluído." : "⚠️ Não foi possível encerrar (já excluído?).") as never,
    );
    return;
  }
}

function cartConfigModal(db: DB): ModalBuilder {
  const config = getCartConfig(db);
  const text = (id: string, label: string, value: string, max = 200) =>
    new TextInputBuilder()
      .setCustomId(id)
      .setLabel(label.slice(0, 45))
      .setStyle(TextInputStyle.Short)
      .setRequired(false)
      .setMaxLength(max)
      .setValue(value.slice(0, max));
  return new ModalBuilder()
    .setCustomId("admin:modal:cart-cfg")
    .setTitle("Configurar carrinhos")
    .addComponents(
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        text("categoria", "ID da categoria", config.categoryId ?? "", 30),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        text("ativado", "Ativado (1/0)", config.enabled ? "1" : "0", 1),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        text("auto", "Exclusão automática (1/0)", config.autoDelete ? "1" : "0", 1),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        text("tempo", "Tempo para excluir (segundos)", String(config.deleteSeconds), 7),
      ),
      new ActionRowBuilder<TextInputBuilder>().addComponents(
        text("cargos", "IDs dos cargos admin (vírgula)", config.adminRoleIds.join(","), 400),
      ),
    );
}

export async function handleCartAdminModal(
  interaction: ModalSubmitInteraction,
  db: DB,
): Promise<void> {
  if (!interaction.customId.startsWith("admin:modal:cart-cfg")) return;
  const category = interaction.fields.getTextInputValue("categoria").trim();
  const enabled = interaction.fields.getTextInputValue("ativado").trim();
  const auto = interaction.fields.getTextInputValue("auto").trim();
  const secondsRaw = interaction.fields.getTextInputValue("tempo").trim();
  const rolesRaw = interaction.fields.getTextInputValue("cargos").trim();

  if (category && !/^\d{5,25}$/.test(category)) {
    await interaction.reply({ content: "❌ ID de categoria inválido.", flags: MessageFlags.Ephemeral });
    return;
  }
  if (category) setSetting(db, "carts_category_id", category);
  if (enabled === "1" || enabled === "0") setSetting(db, "carts_enabled", enabled);
  if (auto === "1" || auto === "0") setSetting(db, "carts_auto_delete", auto);
  const seconds = Number(secondsRaw);
  if (Number.isInteger(seconds) && seconds >= 5 && seconds <= 604800) {
    setSetting(db, "carts_delete_seconds", String(seconds));
  }
  const roles = rolesRaw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^\d{5,25}$/.test(s));
  setSetting(db, "carts_admin_role_ids", roles.join(","));

  addAdminLog(db, interaction.user.id, "cart_settings", `category=${category} enabled=${enabled} auto=${auto} seconds=${secondsRaw}`);
  await interaction.reply({ ...cartAdminView(db, "💾 Configurações salvas."), flags: MessageFlags.Ephemeral } as never);
}
