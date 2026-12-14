import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { DB } from "../../db/index";
import type { VariantWithProduct } from "../../types";
import { generateQrPng } from "../../utils/qr";
import { getConfig } from "../../config";
import { formatBRL } from "../../utils/text";
import { listProducts, getProduct, listVariantsByProduct, getVariantWithProduct } from "../../db/repositories/products";
import { getOrderByPublicId, getOrderDetails, cancelOrder, listUserOrders } from "../../db/repositories/orders";
import { getSetting } from "../../db/repositories/settings";
import { baseVars, buttonLabel, renderTemplateByKey } from "../../services/template-service";
import { toEmbedBuilder } from "../ui/embeds";
import { startCheckout } from "../../services/order-service";
import { confirmPayment } from "../../services/payment-service";
import { deliverOrder } from "../../services/delivery-service";
import { ensureCartForOrder, postCartCheckout } from "../../services/cart-service";
import { getPayment } from "../../services/mercadopago";
import { OutOfStockError, PaymentConfigError, SalesPausedError } from "../../services/errors";
import { logger } from "../../logger";

type ComponentInteraction = ButtonInteraction | StringSelectMenuInteraction;
type StorePayload = {
  embeds?: ReturnType<typeof toEmbedBuilder>[];
  components?: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
  files?: AttachmentBuilder[];
};

const STATUS_LABELS: Record<string, string> = {
  pending: "⏳ Pendente",
  paid: "✅ Pago",
  delivered: "📦 Entregue",
  delivery_failed: "⚠️ Falha na entrega",
  cancelled: "✖️ Cancelado",
  refunded: "↩️ Reembolsado",
};

// ---------------------------- views ----------------------------

function productSelectRow(db: DB): ActionRowBuilder<StringSelectMenuBuilder> | null {
  const products = listProducts(db);
  if (products.length === 0) return null;
  const options = products.slice(0, 25).map((product) => {
    const variants = listVariantsByProduct(db, product.id).filter((v) => v.active === 1);
    const prices = variants.map((v) => v.price_cents);
    const min = prices.length ? Math.min(...prices) : 0;
    const stock = variants.reduce((acc, v) => acc + Number(v.available_keys), 0);
    return new StringSelectMenuOptionBuilder()
      .setLabel(product.name.slice(0, 100))
      .setValue(String(product.id))
      .setDescription(
        `${prices.length ? `a partir de ${formatBRL(min)}` : "sem planos"} • ${stock} em estoque`.slice(0, 100),
      )
      .setEmoji(stock > 0 ? "🟢" : "🔴");
  });
  return new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("store:sel:prod")
      .setPlaceholder("Selecione um produto")
      .addOptions(options),
  );
}

export function homeView(db: DB, userId: string | null): StorePayload {
  const embed = toEmbedBuilder(
    renderTemplateByKey(
      db,
      "store_home",
      baseVars(db, { cliente: userId ? `<@${userId}>` : "cliente" }),
    ),
  );
  const row = productSelectRow(db);
  if (!row) {
    embed.addFields({ name: "🛒 Catálogo", value: "Nenhum produto disponível no momento." });
    return { embeds: [embed], components: [] };
  }
  return { embeds: [embed], components: [row] };
}

function productView(db: DB, userId: string, productId: number): StorePayload {
  const product = getProduct(db, productId);
  if (!product) return { embeds: [toEmbedBuilder(renderTemplateByKey(db, "generic_error", baseVars(db, { erro: "Produto nao encontrado." })))] };
  const variants = listVariantsByProduct(db, productId).filter((v) => v.active === 1);
  const embed = toEmbedBuilder(
    renderTemplateByKey(
      db,
      "store_product",
      baseVars(db, { produto: product.name, descricao: product.description || "Sem descricao.", cliente: `<@${userId}>` }),
    ),
  );
  if (product.image_url) embed.setThumbnail(product.image_url);
  const components: ActionRowBuilder<StringSelectMenuBuilder | ButtonBuilder>[] = [];
  if (variants.length > 0) {
    const select = new StringSelectMenuBuilder()
      .setCustomId("store:sel:variant")
      .setPlaceholder("Selecione a duração")
      .addOptions(
        variants.slice(0, 25).map((v) =>
          new StringSelectMenuOptionBuilder()
            .setLabel(`${v.duration_label} • ${formatBRL(v.price_cents)}`.slice(0, 100))
            .setValue(String(v.id))
            .setDescription(
              (Number(v.available_keys) > 0 ? `${v.available_keys} em estoque` : "Sem estoque no momento").slice(0, 100),
            )
            .setEmoji(Number(v.available_keys) > 0 ? "✅" : "❌"),
        ),
      );
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select));
  }
  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder()
        .setCustomId("store:btn:back:home")
        .setLabel(buttonLabel(db, "btn_back", "⬅️ Voltar"))
        .setStyle(ButtonStyle.Secondary),
    ),
  );
  return { embeds: [embed], components };
}

function variantView(db: DB, userId: string, variantId: number): StorePayload {
  const variant = getVariantWithProduct(db, variantId);
  if (!variant) return { embeds: [toEmbedBuilder(renderTemplateByKey(db, "generic_error", baseVars(db, { erro: "Variacao nao encontrada." })))] };
  const embed = toEmbedBuilder(
    renderTemplateByKey(
      db,
      "store_variant",
      baseVars(db, {
        produto: variant.product_name,
        duracao: variant.duration_label,
        preco: formatBRL(variant.price_cents),
        estoque: String(variant.available_keys),
        cliente: `<@${userId}>`,
      }),
    ),
  );
  if (variant.product_image_url) embed.setThumbnail(variant.product_image_url);
  const buy = new ButtonBuilder()
    .setCustomId(`store:btn:buy:${variant.id}`)
    .setLabel(buttonLabel(db, "btn_buy", "🛒 Comprar"))
    .setStyle(ButtonStyle.Success)
    .setDisabled(Number(variant.available_keys) <= 0);
  const back = new ButtonBuilder()
    .setCustomId(`store:btn:back:prod:${variant.product_id}`)
    .setLabel(buttonLabel(db, "btn_back", "⬅️ Voltar"))
    .setStyle(ButtonStyle.Secondary);
  return { embeds: [embed], components: [new ActionRowBuilder<ButtonBuilder>().addComponents(back, buy)] };
}

async function pixView(db: DB, publicId: string): Promise<StorePayload> {
  const order = getOrderByPublicId(db, publicId);
  if (!order) return { embeds: [toEmbedBuilder(renderTemplateByKey(db, "generic_error", baseVars(db, { erro: "Pedido nao encontrado." })))] };
  const variant = getVariantWithProduct(db, order.variant_id);
  const embed = toEmbedBuilder(
    renderTemplateByKey(
      db,
      "pix_payment",
      baseVars(db, {
        pedido: order.public_id,
        produto: variant?.product_name ?? "-",
        duracao: variant?.duration_label ?? "-",
        preco: formatBRL(order.total_cents),
        pix: order.pix_code ?? "-",
        cliente: `<@${order.user_id}>`,
      }),
    ),
  );
  const files: AttachmentBuilder[] = [];
  if (order.pix_qr_base64) {
    const buffer = Buffer.from(order.pix_qr_base64, "base64");
    files.push(new AttachmentBuilder(buffer, { name: "pix.png" }));
    embed.setImage("attachment://pix.png");
  } else if (order.pix_code) {
    const buffer = await generateQrPng(order.pix_code);
    files.push(new AttachmentBuilder(buffer, { name: "pix.png" }));
    embed.setImage("attachment://pix.png");
  }
  if (order.expires_at) {
    const unix = Math.floor(new Date(order.expires_at).getTime() / 1000);
    embed.addFields({ name: "⏳ Expira em", value: `<t:${unix}:R> (<t:${unix}:f>)`, inline: false });
  }
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`store:btn:check:${order.public_id}`)
      .setLabel(buttonLabel(db, "btn_check_payment", "🔄 Verificar pagamento"))
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder()
      .setCustomId(`store:btn:cancel:${order.public_id}`)
      .setLabel(buttonLabel(db, "btn_cancel", "✖️ Cancelar"))
      .setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [embed], components: [row], files };
}

function orderStatusView(
  db: DB,
  templateKey: string,
  orderPublicId: string,
  extra: Record<string, string> = {},
): StorePayload {
  const details = getOrderDetails(db, orderPublicId);
  const vars = baseVars(db, {
    pedido: orderPublicId,
    produto: details?.product_name ?? "-",
    duracao: details?.duration_label ?? "-",
    preco: details ? formatBRL(details.total_cents) : "-",
    cliente: details ? `<@${details.user_id}>` : "-",
    ...extra,
  });
  return { embeds: [toEmbedBuilder(renderTemplateByKey(db, templateKey, vars))] };
}

/** Pagamento pendente: mantem o codigo Pix visivel para o cliente ainda poder pagar. */
function pendingView(db: DB, orderPublicId: string, pixCode?: string | null): StorePayload {
  const payload = orderStatusView(db, "payment_pending", orderPublicId);
  if (pixCode) {
    payload.embeds?.[0]?.addFields({
      name: "Código Pix (copia e cola)",
      value: `\`\`\`\n${pixCode.slice(0, 1000)}\n\`\`\``,
    });
  }
  return payload;
}

// ---------------------------- responses ----------------------------

function checkAgainRow(db: DB, publicId: string): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`store:btn:check:${publicId}`)
      .setLabel(buttonLabel(db, "btn_check_payment", "🔄 Verificar pagamento"))
      .setStyle(ButtonStyle.Primary),
  );
}

/** Remove a mensagem efemera do usuario (pagamento/cancelamento/erro resolvido). */
async function dismissReply(interaction: ButtonInteraction): Promise<void> {
  try {
    await interaction.deleteReply();
  } catch {
    // mensagem ja removida ou token expirado
  }
}

/** Agenda a remocao para o usuario ainda conseguir ler o erro. */
function scheduleDismiss(interaction: ButtonInteraction, delayMs = 8_000): void {
  const timer = setTimeout(() => {
    void interaction.deleteReply().catch(() => undefined);
  }, delayMs);
  timer.unref?.();
}

/** Nova mensagem efemera (usada a partir do catalogo, que nunca e editado). */
async function replyNew(interaction: ComponentInteraction, payload: StorePayload): Promise<void> {
  await interaction.reply({ ...(payload as object), flags: MessageFlags.Ephemeral } as never);
}

/**
 * Reaproveita a MESMA mensagem temporaria de selecao (produto/duracao) em vez
 * de acumular mensagens. Se a mensagem original for o catalogo (nao efemera),
 * responde em uma nova.
 */
async function updateOrReply(interaction: ComponentInteraction, payload: StorePayload): Promise<void> {
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await interaction.update(payload as never);
  } else {
    await replyNew(interaction, payload);
  }
}

// ---------------------------- command ----------------------------

export async function handleStoreCommand(
  interaction: ChatInputCommandInteraction,
  db: DB,
  isNewUser = false,
): Promise<void> {
  const view = homeView(db, interaction.user.id);
  const embeds = [...view.embeds ?? []];
  if (isNewUser) {
    embeds.unshift(
      toEmbedBuilder(
        renderTemplateByKey(db, "welcome", baseVars(db, { cliente: `<@${interaction.user.id}>` })),
      ),
    );
  }
  await interaction.reply({ embeds, components: view.components, flags: MessageFlags.Ephemeral } as never);
}

// ---------------------------- components ----------------------------

export async function handleStoreComponent(
  interaction: ComponentInteraction,
  db: DB,
): Promise<void> {
  const parts = interaction.customId.split(":");
  if (parts[0] !== "store") return;

  if (interaction.isStringSelectMenu()) {
    if (parts[1] === "sel" && parts[2] === "prod") {
      // veio do catalogo: responde em nova mensagem, sem alterar o conteudo do catalogo
      await replyNew(interaction, productView(db, interaction.user.id, Number(interaction.values[0])));
      // O Discord mantem a ultima opcao escolhida exibida no menu. Re-renderizar
      // somente o componente (mesmas opcoes, mesmo embed) devolve o placeholder.
      try {
        const row = productSelectRow(db);
        if (row) await interaction.message.edit({ components: [row] });
      } catch (err) {
        logger.warn("Nao foi possivel resetar o menu do catalogo", err);
      }
      return;
    }
    if (parts[1] === "sel" && parts[2] === "variant") {
      // reaproveita a mensagem temporaria do produto
      await updateOrReply(interaction, variantView(db, interaction.user.id, Number(interaction.values[0])));
      return;
    }
    return;
  }

  // buttons
  if (parts[1] !== "btn") return;
  const action = parts[2];
  const arg = parts[3];

  if (action === "back" && arg === "home") {
    // remove a mensagem temporaria de selecao (o catalogo permanece)
    if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
      await dismissReply(interaction);
    } else {
      await replyNew(interaction, homeView(db, interaction.user.id));
    }
    return;
  }
  if (action === "back" && arg === "prod") {
    await updateOrReply(interaction, productView(db, interaction.user.id, Number(parts[4])));
    return;
  }
  if (action === "buy") {
    const variantId = Number(arg);
    const variant = getVariantWithProduct(db, variantId);
    if (!variant || Number(variant.available_keys) <= 0) {
      await interaction.reply({
        ...orderStatusView(db, "out_of_stock", "-", { produto: variant?.product_name ?? "-", duracao: variant?.duration_label ?? "-" }),
        flags: MessageFlags.Ephemeral,
      } as never);
      return;
    }
    // Reaproveita a mensagem de selecao como aviso temporario (sem acumular).
    await interaction.update({
      embeds: [
        new EmbedBuilder()
          .setTitle("🛒 Criando seu carrinho...")
          .setDescription("Aguarde um instante.")
          .setColor(0x5865f2),
      ],
      components: [],
    });
    await beginCheckout(interaction, db, variant);
    return;
  }
  if (action === "check") {
    await handleCheckPayment(interaction, db, arg);
    return;
  }
  if (action === "cancel") {
    const order = getOrderByPublicId(db, arg);
    if (!order || order.user_id !== interaction.user.id) {
      await interaction.reply({
        embeds: [toEmbedBuilder(renderTemplateByKey(db, "generic_error", baseVars(db, { erro: "Este pedido nao pertence a voce." })))],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferUpdate();
    cancelOrder(db, order.id);
    await dismissReply(interaction);
    return;
  }
  if (action === "retry") {
    const order = getOrderByPublicId(db, arg);
    if (!order || order.user_id !== interaction.user.id) {
      await interaction.reply({
        embeds: [toEmbedBuilder(renderTemplateByKey(db, "generic_error", baseVars(db, { erro: "Este pedido nao pertence a voce." })))],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferUpdate();
    const outcome = await deliverOrder(interaction.client, db, order.id);
    if (outcome.ok) {
      await dismissReply(interaction);
    } else {
      await interaction.editReply(await deliveryFailedView(db, arg, outcome.error ?? "Erro desconhecido") as never);
    }
    return;
  }
}

async function deliveryFailedView(db: DB, publicId: string, error: string): Promise<StorePayload> {
  const payload = orderStatusView(db, "delivery_dm_failed", publicId);
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder()
      .setCustomId(`store:btn:retry:${publicId}`)
      .setLabel(buttonLabel(db, "btn_receive", "📩 Receber Key"))
      .setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId("store:btn:back:home").setLabel("🛍️ Voltar à loja").setStyle(ButtonStyle.Secondary),
  );
  return { ...payload, components: [row] };
}

async function handleCheckPayment(
  interaction: ButtonInteraction,
  db: DB,
  publicId: string,
): Promise<void> {
  await interaction.deferUpdate();
  const order = getOrderByPublicId(db, publicId);
  if (!order) {
    await interaction.editReply(orderStatusView(db, "generic_error", publicId, { erro: "Pedido nao encontrado." }));
    return;
  }
  if (order.user_id !== interaction.user.id) {
    await interaction.editReply(orderStatusView(db, "generic_error", publicId, { erro: "Este pedido nao pertence a voce." }));
    return;
  }
  if (["delivered", "paid", "delivery_failed"].includes(order.status)) {
    // pagamento ja confirmado; tenta reentrega se necessario
    const outcome = await deliverOrder(interaction.client, db, order.id);
    if (outcome.ok) {
      await dismissReply(interaction);
    } else {
      await interaction.editReply(await deliveryFailedView(db, publicId, outcome.error ?? "Erro desconhecido") as never);
    }
    return;
  }
  const config = getConfig();
  if (!config.mpAccessToken || !order.mp_payment_id) {
    await interaction.editReply({ ...pendingView(db, publicId, order.pix_code), components: [checkAgainRow(db, publicId)] } as never);
    return;
  }
  try {
    const payment = await getPayment(config.mpAccessToken, order.mp_payment_id);
    const result = confirmPayment(db, payment);
    if (result.confirmed) {
      const outcome = await deliverOrder(interaction.client, db, order.id);
      if (outcome.ok) {
        await dismissReply(interaction);
      } else {
        await interaction.editReply(await deliveryFailedView(db, publicId, outcome.error ?? "Erro desconhecido") as never);
      }
    } else if (payment.status === "cancelled" || payment.status === "expired" || payment.status === "rejected") {
      await dismissReply(interaction);
    } else {
      await interaction.editReply({ ...pendingView(db, publicId, order.pix_code), components: [checkAgainRow(db, publicId)] } as never);
    }
  } catch (err) {
    logger.error("Falha ao consultar pagamento", err);
    await interaction.editReply(orderStatusView(db, "generic_error", publicId, { erro: "Nao foi possivel consultar o pagamento agora. Tente novamente." }));
  }
}

// ---------------------------- checkout ----------------------------

/**
 * Executa o checkout apos o defer. O Mercado Pago exige o campo payer.email
 * na API, entao usamos um endereco tecnico derivado do ID do usuario - o
 * cliente nao precisa digitar nada.
 */
async function beginCheckout(
  interaction: ButtonInteraction,
  db: DB,
  variant: VariantWithProduct,
): Promise<void> {
  try {
    const { order } = await startCheckout(db, getConfig(), {
      variant,
      userId: interaction.user.id,
      payerEmail: `${interaction.user.id}@example.com`,
      guildId: interaction.guildId,
      channelId: interaction.channelId,
    });

    // Compra em carrinho privado (se configurado). A mensagem da loja nao e tocada.
    const guild = interaction.guild;
    if (guild) {
      const cart = await ensureCartForOrder(interaction.client, db, guild, interaction.user, order.id);
      if (cart.ok && cart.channelId) {
        const posted = await postCartCheckout(interaction.client, db, cart.channelId, order.id);
        if (posted) {
          await interaction.editReply({
            embeds: [
              new EmbedBuilder()
                .setTitle("🛒 Carrinho privado")
                .setDescription(
                  `Seu carrinho ${cart.reused ? "existente foi reutilizado" : "foi criado"}: <#${cart.channelId}>\n\nO pagamento Pix está dentro do canal. Continue por lá!`,
                )
                .setFooter({ text: "Esta mensagem será apagada em 5 segundos." })
                .setColor(0x57f287),
            ],
          } as never);
          // Aviso temporario: some sozinho apos 5s (best-effort; falha nao interrompe nada).
          const timer = setTimeout(() => {
            void interaction.deleteReply().catch(() => undefined);
          }, 5_000);
          timer.unref?.();
          return;
        }
      }
      logger.warn(`Carrinho indisponivel (${cart.error ?? "falha ao enviar mensagem"}); usando checkout efemero.`);
    }

    await interaction.editReply((await pixView(db, order.public_id)) as never);
  } catch (err) {
    if (err instanceof OutOfStockError) {
      await interaction.editReply(orderStatusView(db, "out_of_stock", "-", { produto: variant.product_name, duracao: variant.duration_label }) as never);
    } else if (err instanceof SalesPausedError) {
      await interaction.editReply(orderStatusView(db, "generic_error", "-", { erro: "As vendas estao pausadas no momento." }) as never);
    } else if (err instanceof PaymentConfigError) {
      await interaction.editReply(orderStatusView(db, "generic_error", "-", { erro: err.message }) as never);
    } else if (err instanceof Error && /Mercado Pago API .*falhou \((401|403)\)/.test(err.message)) {
      logger.error("Credenciais do Mercado Pago recusadas", err);
      await interaction.editReply(
        orderStatusView(db, "generic_error", "-", {
          erro:
            "O Mercado Pago recusou a cobranca: as credenciais configuradas nao sao validas para este ambiente (teste x producao). Avise um administrador.",
        }) as never,
      );
      scheduleDismiss(interaction);
    } else {
      logger.error("Falha ao criar checkout", err);
      await interaction.editReply(orderStatusView(db, "generic_error", "-", { erro: "Nao foi possivel gerar o pagamento. Tente novamente em instantes." }) as never);
      scheduleDismiss(interaction);
    }
  }
}

// ---------------------------- botoes de mensagens personalizadas ----------------------------

export async function handleCustomComponent(interaction: ButtonInteraction, db: DB): Promise<void> {
  if (interaction.customId === "custom:open-store") {
    await interaction.reply({ ...homeView(db, interaction.user.id), flags: MessageFlags.Ephemeral } as never);
  }
}

// ---------------------------- meus pedidos ----------------------------

export async function handleMyOrdersCommand(
  interaction: ChatInputCommandInteraction,
  db: DB,
): Promise<void> {
  const orders = listUserOrders(db, interaction.user.id, 10);
  if (orders.length === 0) {
    await interaction.reply({
      embeds: [toEmbedBuilder(renderTemplateByKey(db, "generic_error", baseVars(db, { erro: "Voce ainda nao fez nenhum pedido." })))],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }
  const fields = orders.map((o) => ({
    name: `${o.public_id} • ${STATUS_LABELS[o.status] ?? o.status}`,
    value: `**${o.product_name}** (${o.duration_label}) — ${formatBRL(o.total_cents)}\nData: ${new Date(o.created_at).toLocaleString("pt-BR")}${o.delivery_status === "failed" || (o.status !== "delivered" && o.key_status === "reserved") ? "\n⚠️ Entrega pendente" : ""}`,
    inline: false,
  }));
  const embeds = [
    new EmbedBuilder()
      .setTitle("📋 Meus pedidos")
      .setColor(0x5865f2)
      .setFields(fields)
      .setTimestamp(new Date()),
  ];

  const pending = orders.filter((o) => ["paid", "delivery_failed"].includes(o.status));
  const components: ActionRowBuilder<ButtonBuilder>[] = [];
  if (pending.length > 0) {
    components.push(
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        pending.slice(0, 5).map((o) =>
          new ButtonBuilder()
            .setCustomId(`store:btn:retry:${o.public_id}`)
            .setLabel(`📩 Receber ${o.public_id}`)
            .setStyle(ButtonStyle.Primary),
        ),
      ),
    );
  }
  await interaction.reply({ embeds, components, flags: MessageFlags.Ephemeral });
}

export function storefrontCaption(db: DB): string {
  const name = getSetting(db, "store_name") ?? "Minha Loja";
  return `Loja: ${name}`;
}
