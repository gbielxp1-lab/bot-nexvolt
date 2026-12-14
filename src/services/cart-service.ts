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
  type OverwriteResolvable,
  type TextChannel,
  type User,
} from "discord.js";
import type { DB } from "../db/index";
import {
  closeCart,
  createCart,
  findOpenCartForUser,
  getCartById,
  getCartByChannel,
  getOpenCartByOrder,
  listCartsDueForDeletion,
  listOpenCartsWithOrders,
  markCartDeleted,
  setCartCheckoutMessage,
  setCartOrder,
  type CartRow,
} from "../db/repositories/carts";
import { getDeliveryByOrder, getOrderById } from "../db/repositories/orders";
import { getSetting, getSettingBool, getSettingNumber } from "../db/repositories/settings";
import { getVariantWithProduct } from "../db/repositories/products";
import { getConfig } from "../config";
import { formatBRL } from "../utils/text";
import { generateQrPng } from "../utils/qr";
import { logger } from "../logger";
import { sendLog } from "./log-service";

// ---------------------------- configuracao ----------------------------

export interface CartConfig {
  enabled: boolean;
  categoryId: string | null;
  autoDelete: boolean;
  deleteSeconds: number;
  adminRoleIds: string[];
}

export function getCartConfig(db: DB): CartConfig {
  return {
    enabled: getSettingBool(db, "carts_enabled", true),
    categoryId: getSetting(db, "carts_category_id") || null,
    autoDelete: getSettingBool(db, "carts_auto_delete", true),
    deleteSeconds: getSettingNumber(db, "carts_delete_seconds", 10),
    adminRoleIds: (getSetting(db, "carts_admin_role_ids") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  };
}

// ---------------------------- permissões ----------------------------

export interface CartOverwriteInput {
  everyoneId: string;
  userId: string;
  botId: string;
  adminRoleIds: string[];
  ownerUserIds?: string[];
}

/**
 * Permissoes do carrinho: @everyone nao ve nada; o dono, o bot e a equipe
 * autorizada veem. Retorna lista pura (testavel).
 */
export function buildCartOverwrites(input: CartOverwriteInput): OverwriteResolvable[] {
  const overwrites: OverwriteResolvable[] = [
    { id: input.everyoneId, deny: [PermissionFlagsBits.ViewChannel] },
    {
      id: input.userId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
      ],
    },
    {
      id: input.botId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ManageChannels,
        PermissionFlagsBits.ManageMessages,
        PermissionFlagsBits.EmbedLinks,
        PermissionFlagsBits.AttachFiles,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    },
  ];
  const seen = new Set([input.everyoneId, input.userId, input.botId]);
  for (const roleId of input.adminRoleIds) {
    if (!roleId || seen.has(roleId)) continue;
    seen.add(roleId);
    overwrites.push({
      id: roleId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
        PermissionFlagsBits.EmbedLinks,
      ],
    });
  }
  for (const userId of input.ownerUserIds ?? []) {
    if (!userId || seen.has(userId)) continue;
    seen.add(userId);
    overwrites.push({
      id: userId,
      allow: [
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.ReadMessageHistory,
      ],
    });
  }
  return overwrites;
}

export function cartChannelName(username: string): string {
  const clean =
    username
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "cliente";
  return `🛒・carrinho-${clean}`;
}

// ---------------------------- criacao ----------------------------

const creating = new Set<string>();

export interface CartOpenResult {
  ok: boolean;
  channelId?: string;
  reused?: boolean;
  error?: string;
}

export async function ensureCartForOrder(
  client: Client,
  db: DB,
  guild: Guild,
  user: User,
  orderId: number,
): Promise<CartOpenResult> {
  const config = getCartConfig(db);
  if (!config.enabled) return { ok: false, error: "Sistema de carrinhos desativado." };
  if (!config.categoryId) return { ok: false, error: "Categoria dos carrinhos nao configurada." };

  const lockKey = `${guild.id}:${user.id}`;
  if (creating.has(lockKey)) {
    const open = findOpenCartForUser(db, guild.id, user.id);
    if (open) {
      setCartOrder(db, open.id, orderId);
      return { ok: true, channelId: open.channel_id, reused: true };
    }
    return { ok: false, error: "Carrinho está sendo criado, aguarde." };
  }
  creating.add(lockKey);
  try {
    const existing = findOpenCartForUser(db, guild.id, user.id);
    if (existing) {
      const channel = await client.channels.fetch(existing.channel_id).catch(() => null);
      if (channel) {
        setCartOrder(db, existing.id, orderId);
        return { ok: true, channelId: existing.channel_id, reused: true };
      }
      markCartDeleted(db, existing.id);
    }

    const category = await guild.channels.fetch(config.categoryId).catch(() => null);
    if (!category || category.type !== ChannelType.GuildCategory) {
      return { ok: false, error: "Categoria configurada invalida." };
    }
    const me = guild.members.me;
    if (!me?.permissions.has(PermissionFlagsBits.ManageChannels)) {
      return { ok: false, error: "Bot sem permissão de Gerenciar Canais." };
    }

    const adminRoleIds = [
      ...new Set(
        [getSetting(db, "admin_role_id"), ...config.adminRoleIds].filter(Boolean) as string[],
      ),
    ];
    const overwrites = buildCartOverwrites({
      everyoneId: guild.roles.everyone.id,
      userId: user.id,
      botId: client.user!.id,
      adminRoleIds,
      ownerUserIds: getConfig().ownerIds,
    });

    const channel = await guild.channels.create({
      name: cartChannelName(user.username),
      type: ChannelType.GuildText,
      parent: category.id,
      topic: `Carrinho privado • ${user.tag} • ${user.id}`,
      permissionOverwrites: overwrites,
    });
    const cart = createCart(db, guild.id, channel.id, user.id);
    setCartOrder(db, cart.id, orderId);
    await sendLog(client, db, "admin_action", "Carrinho privado criado.", [
      { name: "Usuario", value: `<@${user.id}>`, inline: true },
      { name: "Canal", value: `<#${channel.id}>`, inline: true },
    ]);
    return { ok: true, channelId: channel.id, reused: false };
  } catch (err) {
    logger.error("Falha ao criar canal do carrinho", err);
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    creating.delete(lockKey);
  }
}

// ---------------------------- mensagem do carrinho ----------------------------

export interface CartView {
  embeds: EmbedBuilder[];
  components: ActionRowBuilder<ButtonBuilder>[];
  files?: AttachmentBuilder[];
}

export async function buildCartCheckoutView(
  db: DB,
  orderId: number,
  options: { includeQr?: boolean } = {},
): Promise<CartView | null> {
  const order = getOrderById(db, orderId);
  if (!order) return null;
  const variant = getVariantWithProduct(db, order.variant_id);
  const delivery = getDeliveryByOrder(db, order.id);

  let statusText = "⏳ Aguardando pagamento";
  let color = 0xfee75c;
  if (order.status === "delivered") {
    statusText = "📦 Pagamento aprovado • key entregue";
    color = 0x57f287;
  } else if (order.status === "paid" || order.status === "delivery_failed") {
    statusText =
      delivery?.status === "failed"
        ? "⚠️ Pagamento aprovado • falha ao enviar a DM"
        : "✅ Pagamento aprovado • processando entrega";
    color = 0x57f287;
  } else if (order.status === "cancelled") {
    statusText = "✖️ Cancelado / expirado";
    color = 0xed4245;
  }

  const lines = [
    `**Produto:** ${variant?.product_name ?? "-"}`,
    `**Descrição:** ${(variant?.product_description ?? "-").slice(0, 300)}`,
    `**Duração:** ${variant?.duration_label ?? "-"}`,
    `**Valor:** ${formatBRL(order.total_cents)}`,
    `**Pedido:** \`${order.public_id}\``,
    `**Status:** ${statusText}`,
  ];
  if (order.status === "pending") {
    if (order.expires_at) {
      const unix = Math.floor(new Date(order.expires_at).getTime() / 1000);
      lines.push(`**Expira:** <t:${unix}:R> (<t:${unix}:f>)`);
    }
    if (order.pix_code) {
      lines.push("", "**Pix copia e cola:**", `\`\`\`\n${order.pix_code.slice(0, 1000)}\n\`\`\``);
      lines.push("Pague pelo QR Code abaixo ou use o código acima.");
    }
  } else if (order.status === "delivered") {
    lines.push("", "Sua key foi enviada na sua **DM**. Obrigado pela compra! 💙");
  } else if (order.status === "paid" || order.status === "delivery_failed") {
    lines.push("", "A entrega da key será feita na sua **DM**.");
  } else if (order.status === "cancelled") {
    lines.push("", "Este pedido foi cancelado ou expirou. Gere um novo pela loja.");
  }

  const embed = new EmbedBuilder()
    .setTitle("🛒 Carrinho de compra • Pagamento Pix")
    .setDescription(lines.join("\n").slice(0, 4000))
    .setColor(color)
    .setTimestamp(new Date());
  if (variant?.product_image_url) embed.setThumbnail(variant.product_image_url);

  const files: AttachmentBuilder[] = [];
  if (options.includeQr && order.status === "pending") {
    if (order.pix_qr_base64) {
      files.push(new AttachmentBuilder(Buffer.from(order.pix_qr_base64, "base64"), { name: "pix.png" }));
      embed.setImage("attachment://pix.png");
    } else if (order.pix_code) {
      files.push(new AttachmentBuilder(await generateQrPng(order.pix_code), { name: "pix.png" }));
      embed.setImage("attachment://pix.png");
    }
  }

  const row = new ActionRowBuilder<ButtonBuilder>();
  if (order.status === "pending") {
    if (order.pix_code) {
      row.addComponents(
        new ButtonBuilder().setCustomId(`cart:copy:${order.public_id}`).setLabel("📋 Copiar código Pix").setStyle(ButtonStyle.Secondary),
      );
    }
    row.addComponents(
      new ButtonBuilder().setCustomId(`cart:check:${order.public_id}`).setLabel("🔄 Verificar pagamento").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`cart:cancel:${order.public_id}`).setLabel("✖️ Cancelar").setStyle(ButtonStyle.Secondary),
    );
  } else if (order.status === "paid" || order.status === "delivery_failed") {
    row.addComponents(
      new ButtonBuilder().setCustomId(`cart:retry:${order.public_id}`).setLabel("📩 Receber Key").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`cart:check:${order.public_id}`).setLabel("🔄 Verificar pagamento").setStyle(ButtonStyle.Secondary),
    );
  }

  return {
    embeds: [embed],
    components: row.components.length > 0 ? [row] : [],
    files,
  };
}

export async function postCartCheckout(
  client: Client,
  db: DB,
  channelId: string,
  orderId: number,
): Promise<boolean> {
  const channel = await client.channels.fetch(channelId).catch(() => null);
  if (!channel || !channel.isTextBased() || !("send" in channel)) return false;
  const view = await buildCartCheckoutView(db, orderId, { includeQr: true });
  if (!view) return false;
  const sent = await (channel as TextChannel).send({
    embeds: view.embeds,
    components: view.components,
    files: view.files,
  });
  const cart = getCartByChannel(db, channelId);
  if (cart) setCartCheckoutMessage(db, cart.id, sent.id);
  return true;
}

export async function refreshCartForOrder(client: Client, db: DB, orderId: number): Promise<void> {
  const cart = getOpenCartByOrder(db, orderId);
  if (!cart?.checkout_message_id) return;
  try {
    const channel = await client.channels.fetch(cart.channel_id);
    if (!channel || !channel.isTextBased() || !("messages" in channel)) return;
    const message = await (channel as TextChannel).messages.fetch(cart.checkout_message_id).catch(() => null);
    if (!message) return;
    const view = await buildCartCheckoutView(db, orderId);
    if (!view) return;
    await message.edit({ embeds: view.embeds, components: view.components });
  } catch (err) {
    logger.warn(`Falha ao atualizar mensagem do carrinho do pedido ${orderId}`, err);
  }
}

// ---------------------------- ciclo de vida ----------------------------

function deleteAtIso(config: CartConfig): string | null {
  if (!config.autoDelete) return null;
  return new Date(Date.now() + config.deleteSeconds * 1000).toISOString();
}

export function closeCartForOrder(
  db: DB,
  orderId: number,
  status: "completed" | "cancelled",
): void {
  const config = getCartConfig(db);
  const cart = getOpenCartByOrder(db, orderId);
  if (!cart || cart.status !== "open") return;
  closeCart(db, cart.id, status, deleteAtIso(config));
}

/** Fecha o carrinho conforme o estado do pedido e atualiza a mensagem. */
export async function syncCartForOrder(client: Client, db: DB, orderId: number): Promise<void> {
  const order = getOrderById(db, orderId);
  if (!order) return;
  if (order.status === "delivered") closeCartForOrder(db, orderId, "completed");
  else if (order.status === "cancelled") closeCartForOrder(db, orderId, "cancelled");
  await refreshCartForOrder(client, db, orderId);
}

/** Job: fecha carrinhos concluidos/cancelados e exclui os vencidos. */
export async function runCartMaintenance(client: Client, db: DB): Promise<{ closed: number; deleted: number }> {
  let closed = 0;
  for (const row of listOpenCartsWithOrders(db)) {
    if (!row.order_id) continue;
    if (row.order_status === "delivered" || row.order_status === "cancelled") {
      await syncCartForOrder(client, db, row.order_id);
      closed++;
    }
  }

  const config = getCartConfig(db);
  if (!config.autoDelete) return { closed, deleted: 0 };

  let deleted = 0;
  for (const cart of listCartsDueForDeletion(db)) {
    if (cart.order_id) {
      const order = getOrderById(db, cart.order_id);
      // nunca exclui durante pagamento/entrega em andamento
      if (order && ["pending", "paid", "delivery_failed"].includes(order.status)) continue;
    }
    const channel = await client.channels.fetch(cart.channel_id).catch(() => null);
    if (channel && "delete" in channel) {
      await channel.delete("Carrinho encerrado").catch(() => undefined);
    }
    markCartDeleted(db, cart.id);
    deleted++;
    await sendLog(client, db, "admin_action", "Carrinho excluído automaticamente.", [
      { name: "Canal", value: cart.channel_id, inline: true },
      { name: "Pedido", value: cart.order_id ? `#${cart.order_id}` : "—", inline: true },
    ]);
  }
  return { closed, deleted };
}

/** Encerramento manual por administrador: exclui o canal na hora. */
export async function closeCartManually(client: Client, db: DB, cartId: number): Promise<boolean> {
  const cart = getCartById(db, cartId);
  if (!cart || cart.deleted_at) return false;
  const channel = await client.channels.fetch(cart.channel_id).catch(() => null);
  if (channel && "delete" in channel) {
    await channel.delete("Carrinho encerrado por administrador").catch(() => undefined);
  }
  markCartDeleted(db, cartId);
  await sendLog(client, db, "admin_action", "Carrinho encerrado manualmente.", [
    { name: "Canal", value: cart.channel_id, inline: true },
    { name: "Pedido", value: cart.order_id ? `#${cart.order_id}` : "—", inline: true },
  ]);
  return true;
}

export type { CartRow };
