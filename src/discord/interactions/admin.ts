import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
  type ButtonInteraction,
  type ChatInputCommandInteraction,
  type GuildMember,
  type ModalSubmitInteraction,
  type PermissionsBitField,
  type StringSelectMenuInteraction,
  type User,
} from "discord.js";
import type { DB } from "../../db/index";
import { getConfig } from "../../config";
import { formatBRL } from "../../utils/text";
import { formatDate, periodRange, type PeriodKey } from "../../utils/time";
import {
  createProduct,
  createVariant,
  deleteProduct,
  deleteVariant,
  getProduct,
  getVariant,
  getVariantWithProduct,
  listAllVariants,
  listProducts,
  listVariantsByProduct,
  updateProduct,
  updateVariant,
} from "../../db/repositories/products";
import { addKeys, countKeys, listStockSummary } from "../../db/repositories/keys";
import {
  getOrderByPublicId,
  getOrderDetails,
  listRecentOrders,
} from "../../db/repositories/orders";
import { getSetting, setSetting } from "../../db/repositories/settings";
import { getTemplate, listTemplates, updateTemplate } from "../../db/repositories/templates";
import { addAdminLog } from "../../db/repositories/logs";
import { getSalesStats, listSalesBetween } from "../../db/repositories/stats";
import { baseVars, renderTemplateByKey } from "../../services/template-service";
import { toEmbedBuilder } from "../ui/embeds";
import { deliverOrder } from "../../services/delivery-service";
import { sendLog } from "../../services/log-service";
import { homeView } from "./store";
import {
  handleMessageManagerComponent,
  handleMessageManagerModal,
  messageManagerListView,
} from "./message-manager";
import {
  handleVerificationAdminComponent,
  handleVerificationAdminModal,
  verificationAdminView,
} from "./verification";
import { cartAdminView, handleCartAdminComponent, handleCartAdminModal } from "./cart";
import {
  handleProtectionAdminComponent,
  handleProtectionAdminModal,
  protectionAdminView,
} from "./protection";
import { handleTicketAdminComponent, handleTicketAdminModal, ticketAdminView } from "./tickets";
import { getActiveVoiceKeeper } from "../../services/voice-service";
import { contextFrom, isAdmin } from "../permissions";
import { logger } from "../../logger";

type AdminInteraction = ChatInputCommandInteraction | ButtonInteraction | StringSelectMenuInteraction;
type AdminPayload = { embeds: EmbedBuilder[]; components?: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] };

// ---------------------------- permissions ----------------------------

async function deny(interaction: AdminInteraction | ModalSubmitInteraction): Promise<void> {
  const payload = {
    embeds: [new EmbedBuilder().setTitle("⛔ Sem permissao").setDescription("Apenas administradores podem usar isto.").setColor(0xed4245)],
    flags: MessageFlags.Ephemeral,
  };
  if (interaction.deferred || interaction.replied) await interaction.editReply(payload as never);
  else await interaction.reply(payload as never);
}

// ---------------------------- helpers ----------------------------

function sectionEmbed(db: DB, title: string, description: string): EmbedBuilder {
  return new EmbedBuilder().setTitle(title).setDescription(description).setColor(0x5865f2).setTimestamp(new Date());
}

function idOrDash(id: string | null | undefined): string {
  return id ? `<#${id}>` : "nao configurado";
}

export function mpModeLabel(): string {
  const config = getConfig();
  if (!config.mpAccessToken) return "❌ nao configurado (sem access token)";
  return config.mpSandbox ? "🧪 sandbox (MERCADOPAGO_SANDBOX=true)" : "💳 producao";
}

function roleOrDash(id: string | null | undefined): string {
  return id ? `<@&${id}>` : "nao configurado";
}

async function respondAdmin(interaction: ButtonInteraction | StringSelectMenuInteraction, payload: AdminPayload): Promise<void> {
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await interaction.update(payload as never);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral } as never);
  }
}

async function safeReply(
  interaction: AdminInteraction | ModalSubmitInteraction,
  payload: AdminPayload,
): Promise<void> {
  if (interaction.deferred || interaction.replied) {
    await interaction.editReply(payload as never);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral } as never);
  }
}

function backRow(): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
  );
}

// ---------------------------- views ----------------------------

export function mainMenuView(db: DB): AdminPayload {
  const paused = getSetting(db, "sales_paused") === "1";
  const products = listProducts(db, true).length;
  const variants = listAllVariants(db, true).length;
  const embed = sectionEmbed(
    db,
    "🛠️ Painel administrativo",
    [
      `**Loja:** ${getSetting(db, "store_name") ?? "Minha Loja"}`,
      `**Vendas:** ${paused ? "⏸️ pausadas" : "▶️ ativas"}`,
      `**Produtos:** ${products} • **Variacoes:** ${variants}`,
      "",
      "Selecione uma area no menu abaixo.",
    ].join("\n"),
  );
  const select = new StringSelectMenuBuilder()
    .setCustomId("admin:menu")
    .setPlaceholder("O que deseja gerenciar?")
    .addOptions(
      new StringSelectMenuOptionBuilder().setLabel("Produtos").setValue("products").setEmoji("🗂️").setDescription("Criar, editar e remover produtos e duracoes"),
      new StringSelectMenuOptionBuilder().setLabel("Estoque").setValue("stock").setEmoji("🔑").setDescription("Adicionar keys e consultar estoque"),
      new StringSelectMenuOptionBuilder().setLabel("Vendas").setValue("sales").setEmoji("💰").setDescription("Pedidos, faturamento e reenvio de keys"),
      new StringSelectMenuOptionBuilder().setLabel("Cargos").setValue("roles").setEmoji("🏷️").setDescription("Configurar cargo por variacao"),
      new StringSelectMenuOptionBuilder().setLabel("Mensagens").setValue("messages").setEmoji("💬").setDescription("Personalizar textos, cores e imagens"),
      new StringSelectMenuOptionBuilder().setLabel("Gerenciador de Mensagens").setValue("messages_manager").setEmoji("📨").setDescription("Criar, editar e publicar mensagens por canal"),
      new StringSelectMenuOptionBuilder().setLabel("Sistema de Verificação").setValue("verification").setEmoji("🛡️").setDescription("Entrada de membros, CAPTCHA e cargos"),
      new StringSelectMenuOptionBuilder().setLabel("Gerenciamento de Carrinhos").setValue("carts").setEmoji("🛒").setDescription("Carrinhos privados por cliente"),
      new StringSelectMenuOptionBuilder().setLabel("Proteção de Contas").setValue("protection").setEmoji("🛡️").setDescription("Banimento automático no canal de proteção"),
      new StringSelectMenuOptionBuilder().setLabel("Sistema de Tickets").setValue("tickets").setEmoji("🎫").setDescription("Painel de suporte e atendimentos"),
      new StringSelectMenuOptionBuilder().setLabel("Configuracoes").setValue("settings").setEmoji("⚙️").setDescription("Canais, admins, vendas e expiracao"),
      new StringSelectMenuOptionBuilder().setLabel("Estatisticas").setValue("stats").setEmoji("📊").setDescription("Faturamento e produtos mais vendidos"),
    );
  return { embeds: [embed], components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select)] };
}

function productsSection(db: DB, showInactive = false): AdminPayload {
  const all = listProducts(db, true);
  const inactiveCount = all.filter((p) => !p.active).length;
  const products = showInactive ? all : all.filter((p) => p.active);
  const lines = products.length
    ? products.map((p) => {
        const variants = listVariantsByProduct(db, p.id);
        return `\`#${p.id}\` **${p.name}** • ${p.category} • ${variants.length} duração(ões)${p.active ? "" : " *(inativo)*"}`;
      })
    : [showInactive ? "Nenhum produto inativo." : "Nenhum produto ativo na loja."];
  const embed = sectionEmbed(
    db,
    showInactive ? "🗄️ Produtos inativos" : "🗂️ Produtos",
    `${lines.join("\n")}\n\nSelecione um produto para detalhes.${showInactive ? "\n\n_Inativos mantêm o histórico de vendas; reative se quiser._" : ""}`,
  );
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (products.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:prod:view")
          .setPlaceholder("Selecionar produto")
          .addOptions(
            products.slice(0, 25).map((p) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(p.name.slice(0, 100))
                .setValue(String(p.id))
                .setDescription(`#${p.id} • ${p.category}`.slice(0, 100)),
            ),
          ),
      ),
    );
  }
  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("admin:prod:add").setLabel("➕ Adicionar produto").setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(showInactive ? "admin:prod:list:active" : "admin:prod:list:inactive")
        .setLabel(showInactive ? "◀️ Ver ativos" : `🗄️ Ver inativos (${inactiveCount})`)
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
    ),
  );
  return { embeds: [embed], components };
}

function productView(db: DB, productId: number): AdminPayload {
  const product = getProduct(db, productId);
  if (!product) return { embeds: [sectionEmbed(db, "❌ Produto nao encontrado", `ID ${productId}`)], components: [backRow()] };
  const variants = listVariantsByProduct(db, productId);
  const lines = variants.length
    ? variants.map(
        (v) =>
          `\`#${v.id}\` **${v.duration_label}** • ${formatBRL(v.price_cents)} • estoque: ${v.available_keys} • cargo: ${v.role_id ? `<@&${v.role_id}>` : "—"}`,
      )
    : ["Nenhuma duracao cadastrada."];
  const embed = sectionEmbed(
    db,
    `🗂️ ${product.name}`,
    `**ID:** ${product.id}\n**Categoria:** ${product.category}\n**Status:** ${product.active ? "ativo" : "inativo"}\n**Descricao:** ${product.description || "—"}\n**Imagem:** ${product.image_url ?? "—"}\n\n**Durações:**\n${lines.join("\n")}`,
  );
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (variants.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:var:view")
          .setPlaceholder("Selecionar duração")
          .addOptions(
            variants.slice(0, 25).map((v) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(`${v.duration_label} • ${formatBRL(v.price_cents)}`.slice(0, 100))
                .setValue(String(v.id))
                .setDescription(`#${v.id} • estoque ${v.available_keys}`.slice(0, 100)),
            ),
          ),
      ),
    );
  }
  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`admin:var:add:${product.id}`).setLabel("➕ Duração").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId(`admin:prod:edit:${product.id}`).setLabel("✏️ Editar").setStyle(ButtonStyle.Primary),
      new ButtonBuilder()
        .setCustomId(`admin:prod:toggle:${product.id}`)
        .setLabel(product.active ? "⏸️ Desativar" : "▶️ Ativar")
        .setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`admin:prod:del:${product.id}`).setLabel("🗑️ Remover").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId("admin:sec:products").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
    ),
  );
  return { embeds: [embed], components };
}

function variantView(db: DB, variantId: number): AdminPayload {
  const v = getVariantWithProduct(db, variantId);
  if (!v) return { embeds: [sectionEmbed(db, "❌ Variacao nao encontrada", `ID ${variantId}`)], components: [backRow()] };
  const counts = countKeys(db, v.id);
  const embed = sectionEmbed(
    db,
    `🔑 ${v.product_name} — ${v.duration_label}`,
    [
      `**ID:** ${v.id}`,
      `**Preco:** ${formatBRL(v.price_cents)}`,
      `**Cargo:** ${v.role_id ? `<@&${v.role_id}>` : "nao configurado"}`,
      `**Validade do cargo:** ${v.role_expires_days ? `${v.role_expires_days} dia(s)` : "padrao (duração) / nunca"}`,
      `**Dias da duração:** ${v.duration_days ?? "—"}`,
      "",
      `**Estoque:** ${counts.available} disponiveis • ${counts.reserved} reservadas • ${counts.delivered} entregues`,
    ].join("\n"),
  );
  const components = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`admin:var:price:${v.id}`).setLabel("💲 Preco").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`admin:var:role:${v.id}`).setLabel("🏷️ Cargo").setStyle(ButtonStyle.Primary),
      new ButtonBuilder().setCustomId(`admin:keys:add:${v.id}`).setLabel("🔑 Adicionar keys").setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`admin:var:toggle:${v.id}`)
        .setLabel(v.active ? "⏸️ Desativar" : "▶️ Ativar")
        .setStyle(ButtonStyle.Secondary),
    ),
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`admin:var:del:${v.id}`).setLabel("🗑️ Remover").setStyle(ButtonStyle.Danger),
      new ButtonBuilder().setCustomId(`admin:prod:view:${v.product_id}`).setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
    ),
  ];
  return { embeds: [embed], components };
}

function stockSection(db: DB): AdminPayload {
  const products = listProducts(db, true);
  const embed = sectionEmbed(
    db,
    "🔑 Estoque",
    "Selecione um produto para ver as variacoes e adicionar keys.\nUse `/consultar-estoque` para um resumo rapido.",
  );
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (products.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:stock:prod")
          .setPlaceholder("Selecionar produto")
          .addOptions(
            products.slice(0, 25).map((p) =>
              new StringSelectMenuOptionBuilder().setLabel(p.name.slice(0, 100)).setValue(String(p.id)).setEmoji("📦"),
            ),
          ),
      ),
    );
  }
  components.push(backRow());
  return { embeds: [embed], components };
}

function stockVariantsView(db: DB, productId: number): AdminPayload {
  const product = getProduct(db, productId);
  const variants = product ? listVariantsByProduct(db, productId) : [];
  const embed = sectionEmbed(
    db,
    `🔑 Estoque • ${product?.name ?? "?"}`,
    variants.length
      ? variants.map((v) => `\`#${v.id}\` **${v.duration_label}** • ${v.available_keys} disponiveis • ${formatBRL(v.price_cents)}`).join("\n")
      : "Nenhuma variacao.",
  );
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (variants.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:stock:variant")
          .setPlaceholder("Selecionar duração")
          .addOptions(
            variants.slice(0, 25).map((v) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(`${v.duration_label} • ${formatBRL(v.price_cents)}`.slice(0, 100))
                .setValue(String(v.id))
                .setDescription(`${v.available_keys} em estoque`.slice(0, 100)),
            ),
          ),
      ),
    );
  }
  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("admin:sec:stock").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
    ),
  );
  return { embeds: [embed], components };
}

function stockVariantView(db: DB, variantId: number): AdminPayload {
  return variantView(db, variantId);
}

function salesSection(db: DB): AdminPayload {
  const embed = sectionEmbed(
    db,
    "💰 Vendas",
    "Consulte o faturamento por periodo, veja os pedidos recentes ou busque um pedido pelo ID.",
  );
  const select = new StringSelectMenuBuilder()
    .setCustomId("admin:sales:period")
    .setPlaceholder("Ver estatisticas do periodo")
    .addOptions(
      new StringSelectMenuOptionBuilder().setLabel("Hoje").setValue("hoje").setEmoji("📅"),
      new StringSelectMenuOptionBuilder().setLabel("Ultimos 7 dias").setValue("7d").setEmoji("🗓️"),
      new StringSelectMenuOptionBuilder().setLabel("Ultimos 30 dias").setValue("30d").setEmoji("🗓️"),
      new StringSelectMenuOptionBuilder().setLabel("Total").setValue("total").setEmoji("📈"),
    );
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(select),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:sales:recent").setLabel("🧾 Pedidos recentes").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:sales:lookup").setLabel("🔎 Buscar pedido").setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function statsView(db: DB, period: PeriodKey, backId = "admin:sec:sales"): AdminPayload {
  const { from, to } = periodRange(period);
  const stats = getSalesStats(db, from.toISOString(), to.toISOString());
  const top = stats.topProducts.length
    ? stats.topProducts.map((p, i) => `${i + 1}. **${p.name}** — ${p.sold} venda(s) • ${formatBRL(p.revenueCents)}`).join("\n")
    : "Nenhuma venda no periodo.";
  const embed = sectionEmbed(
    db,
    `📊 Estatisticas • ${period}`,
    [
      `**Faturamento:** ${formatBRL(stats.revenueCents)}`,
      `**Pedidos:** ${stats.totalOrders} total • ${stats.paidOrders} pagos • ${stats.deliveredOrders} entregues • ${stats.pendingOrders} pendentes`,
      `**Keys:** ${stats.keysAvailable} disponiveis • ${stats.keysDelivered} entregues`,
      "",
      "**Produtos mais vendidos:**",
      top,
    ].join("\n"),
  );
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(backId).setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function salesHistoryView(db: DB, period: PeriodKey): AdminPayload {
  const { from, to } = periodRange(period);
  const rows = listSalesBetween(db, from.toISOString(), to.toISOString(), 25);
  const lines = rows.length
    ? rows.map((r) => `\`${r.public_id}\` • ${r.product_name} (${r.duration_label}) • ${formatBRL(r.total_cents)} • ${r.status}`)
    : ["Nenhum pedido no periodo."];
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (rows.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:order:view")
          .setPlaceholder("Abrir um pedido")
          .addOptions(
            rows.slice(0, 25).map((r) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(r.public_id)
                .setValue(r.public_id)
                .setDescription(`${r.product_name} • ${formatBRL(r.total_cents)} • ${r.status}`.slice(0, 100)),
            ),
          ),
      ),
    );
  }
  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("admin:sec:sales").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
    ),
  );
  return {
    embeds: [sectionEmbed(db, `🧾 Historico de vendas • ${period}`, lines.join("\n"))],
    components,
  };
}

function orderView(db: DB, publicId: string): AdminPayload {
  const details = getOrderDetails(db, publicId);
  if (!details) return { embeds: [sectionEmbed(db, "❌ Pedido nao encontrado", `\`${publicId}\``)], components: [backRow()] };
  const embed = sectionEmbed(
    db,
    `🧾 Pedido ${details.public_id}`,
    [
      `**Status:** ${details.status}`,
      `**Cliente:** <@${details.user_id}>`,
      `**Produto:** ${details.product_name} — ${details.duration_label}`,
      `**Valor:** ${formatBRL(details.total_cents)}`,
      `**Criado em:** ${formatDate(details.created_at)}`,
      `**Pago em:** ${formatDate(details.paid_at)}`,
      `**Mercado Pago:** ${details.mp_payment_id ?? "—"}`,
      `**Key:** ${details.key_status ? `${details.key_status} (${details.key_value ? "••••" + details.key_value.slice(-4) : "?"})` : "nao reservada"}`,
      `**Entrega:** ${details.delivery_status ?? "—"}${details.delivery_error ? ` • ${details.delivery_error}` : ""}`,
    ].join("\n"),
  );
  const components = [
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(`admin:order:resend:${details.public_id}`).setLabel("📩 Reenviar key").setStyle(ButtonStyle.Primary).setDisabled(!details.key_value),
      new ButtonBuilder().setCustomId("admin:sec:sales").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
    ),
  ];
  return { embeds: [embed], components };
}

function rolesSection(db: DB): AdminPayload {
  const variants = listAllVariants(db, true);
  const embed = sectionEmbed(db, "🏷️ Cargos", "Selecione uma variacao para configurar o cargo entregue aos compradores.");
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (variants.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:role:pick")
          .setPlaceholder("Selecionar duração")
          .addOptions(
            variants.slice(0, 25).map((v) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(`${v.product_name} • ${v.duration_label}`.slice(0, 100))
                .setValue(String(v.id))
                .setDescription((v.role_id ? `Cargo: ${v.role_id}` : "Sem cargo configurado").slice(0, 100)),
            ),
          ),
      ),
    );
  }
  components.push(backRow());
  return { embeds: [embed], components };
}

function messagesSection(db: DB): AdminPayload {
  const templates = listTemplates(db);
  const embed = sectionEmbed(
    db,
    "💬 Mensagens",
    "Selecione uma mensagem para editar titulo, descricao, cor, imagens e rodape.\nVariaveis: `{cliente}` `{produto}` `{duracao}` `{preco}` `{key}` `{pedido}` `{data}` `{pix}` `{estoque}` `{loja}`",
  );
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:msg:pick")
          .setPlaceholder("Selecionar mensagem")
          .addOptions(
            templates.slice(0, 25).map((t) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(t.key.slice(0, 100))
                .setValue(t.key)
                .setDescription((t.title ?? t.description).slice(0, 100)),
            ),
          ),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:msg:buttons").setLabel("🔤 Textos dos botoes").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

const SAMPLE_VARS = {
  cliente: "@cliente",
  produto: "Painel A",
  duracao: "1 mes",
  preco: "R$ 29,90",
  key: "XXXX-XXXX-XXXX",
  pedido: "PED-EXEMPLO",
  pix: "00020101021226870014br.gov.bcb.pix...",
  estoque: "10",
  categoria: "Paineis",
  descricao: "Descricao do produto",
  erro: "Mensagem de erro",
};

function templateView(db: DB, key: string): AdminPayload {
  const rendered = renderTemplateByKey(db, key, baseVars(db, SAMPLE_VARS));
  const embed = toEmbedBuilder(rendered);
  embed.setFooter({ text: `Editando: ${key}` });
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`admin:msg:content:${key}`).setLabel("✏️ Conteudo").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`admin:msg:images:${key}`).setLabel("🖼️ Imagens").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`admin:msg:footer:${key}`).setLabel("📎 Rodape").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:sec:messages").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function settingsSection(db: DB): AdminPayload {
  const paused = getSetting(db, "sales_paused") === "1";
  const expiry = getSetting(db, "role_expiry_enabled") === "1";
  const embed = sectionEmbed(
    db,
    "⚙️ Configuracoes",
    [
      `**Nome da loja:** ${getSetting(db, "store_name") ?? "—"}`,
      `**Canal da loja:** ${idOrDash(getSetting(db, "store_channel_id"))}`,
      `**Canal de logs:** ${idOrDash(getSetting(db, "log_channel_id"))}`,
      `**Cargo admin:** ${roleOrDash(getSetting(db, "admin_role_id"))}`,
      `**Canal de voz (24/7):** ${idOrDash(getSetting(db, "voice_channel_id"))}`,
      `**Mercado Pago:** ${mpModeLabel()}`,
      `**Expiracao do Pix:** ${getSetting(db, "pix_expiration_minutes") ?? "30"} minuto(s)`,
      `**URL de suporte:** ${getSetting(db, "support_url") || "—"}`,
      `**Vendas:** ${paused ? "⏸️ pausadas" : "▶️ ativas"}`,
      `**Expiracao de cargos:** ${expiry ? "✅ ativada" : "❌ desativada"}`,
    ].join("\n"),
  );
  return {
    embeds: [embed],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:cfg:channels").setLabel("📺 Canais / Loja").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:cfg:adminrole").setLabel("🛡️ Cargo admin").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:cfg:expiry").setLabel(expiry ? "🔁 Desativar expiracao" : "🔁 Ativar expiracao").setStyle(ButtonStyle.Secondary),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId("admin:cfg:pause").setLabel(paused ? "▶️ Reativar vendas" : "⏸️ Pausar vendas").setStyle(paused ? ButtonStyle.Success : ButtonStyle.Danger),
        new ButtonBuilder().setCustomId("admin:cfg:publish").setLabel("📢 Publicar loja").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:cfg:voice").setLabel("🔊 Canal de voz").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:cfg:image").setLabel("🖼️ Imagem da loja").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

// ---------------------------- modals ----------------------------

function modal(customId: string, title: string, inputs: TextInputBuilder[]): ModalBuilder {
  const m = new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45));
  for (const input of inputs.slice(0, 5)) m.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return m;
}

function textInput(
  id: string,
  label: string,
  opts: { value?: string | null; required?: boolean; paragraph?: boolean; placeholder?: string; max?: number } = {},
): TextInputBuilder {
  const t = new TextInputBuilder()
    .setCustomId(id)
    .setLabel(label.slice(0, 45))
    .setStyle(opts.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short)
    .setRequired(opts.required ?? false)
    .setMaxLength(opts.max ?? 1000);
  if (opts.value) t.setValue(opts.value.slice(0, opts.max ?? 1000));
  if (opts.placeholder) t.setPlaceholder(opts.placeholder);
  return t;
}

function productAddModal(): ModalBuilder {
  return modal("admin:modal:product-add", "Novo produto", [
    textInput("nome", "Nome", { required: true, max: 100 }),
    textInput("descricao", "Descricao", { paragraph: true, max: 1000 }),
    textInput("categoria", "Categoria", { placeholder: "Geral", max: 50 }),
    textInput("imagem", "URL da imagem (opcional)", { max: 300 }),
  ]);
}

function productEditModal(db: DB, productId: number): ModalBuilder {
  const p = getProduct(db, productId);
  return modal(`admin:modal:product-edit:${productId}`, "Editar produto", [
    textInput("nome", "Nome", { required: true, value: p?.name, max: 100 }),
    textInput("descricao", "Descricao", { paragraph: true, value: p?.description, max: 1000 }),
    textInput("categoria", "Categoria", { value: p?.category, max: 50 }),
    textInput("imagem", "URL da imagem (opcional)", { value: p?.image_url, max: 300 }),
  ]);
}

function variantAddModal(productId: number): ModalBuilder {
  return modal(`admin:modal:variant-add:${productId}`, "Nova duracao", [
    textInput("duracao", "Duracao (ex: 1 mes)", { required: true, max: 50 }),
    textInput("dias", "Dias da duracao (numero, opcional)", { max: 5 }),
    textInput("preco", "Preco em reais (ex: 29.90)", { required: true, max: 20 }),
    textInput("cargo", "ID do cargo (opcional)", { max: 30 }),
    textInput("validade-cargo", "Validade do cargo em dias (opcional)", { max: 5 }),
  ]);
}

function variantPriceModal(db: DB, variantId: number): ModalBuilder {
  const v = getVariant(db, variantId);
  return modal(`admin:modal:variant-price:${variantId}`, "Editar preco", [
    textInput("preco", "Novo preco em reais", {
      required: true,
      value: v ? (v.price_cents / 100).toFixed(2) : "",
      max: 20,
    }),
  ]);
}

function variantRoleModal(db: DB, variantId: number): ModalBuilder {
  const v = getVariant(db, variantId);
  return modal(`admin:modal:variant-role:${variantId}`, "Configurar cargo", [
    textInput("cargo", "ID do cargo (vazio remove)", { value: v?.role_id, max: 30 }),
    textInput("validade", "Validade em dias (opcional)", { value: v?.role_expires_days ? String(v.role_expires_days) : "", max: 5 }),
  ]);
}

function keysAddModal(variantId: number): ModalBuilder {
  return modal(`admin:modal:keys-add:${variantId}`, "Adicionar keys", [
    textInput("keys", "Keys (uma por linha, ou separadas por virgula)", { required: true, paragraph: true, max: 4000 }),
  ]);
}

function templateContentModal(db: DB, key: string): ModalBuilder {
  const t = getTemplate(db, key);
  return modal(`admin:modal:template-content:${key}`, `Conteudo: ${key}`, [
    textInput("titulo", "Titulo (vazio remove)", { value: t?.title, max: 256 }),
    textInput("descricao", "Descricao", { required: true, value: t?.description, paragraph: true, max: 4000 }),
    textInput("cor", "Cor hex (ex: #5865F2)", { value: t?.color, max: 7 }),
  ]);
}

function templateImagesModal(db: DB, key: string): ModalBuilder {
  const t = getTemplate(db, key);
  return modal(`admin:modal:template-images:${key}`, `Imagens: ${key}`, [
    textInput("imagem", "URL da imagem/banner", { value: t?.image_url, max: 300 }),
    textInput("miniatura", "URL da miniatura", { value: t?.thumbnail_url, max: 300 }),
  ]);
}

function templateFooterModal(db: DB, key: string): ModalBuilder {
  const t = getTemplate(db, key);
  return modal(`admin:modal:template-footer:${key}`, `Rodape: ${key}`, [
    textInput("rodape", "Rodape (vazio remove)", { value: t?.footer, max: 2000 }),
  ]);
}

function buttonsEditModal(db: DB): ModalBuilder {
  return modal("admin:modal:buttons-edit", "Textos dos botoes", [
    textInput("btn_buy", "Botao comprar", { value: getSetting(db, "btn_buy"), max: 80 }),
    textInput("btn_back", "Botao voltar", { value: getSetting(db, "btn_back"), max: 80 }),
    textInput("btn_receive", "Botao receber key", { value: getSetting(db, "btn_receive"), max: 80 }),
    textInput("btn_check_payment", "Botao verificar pagamento", { value: getSetting(db, "btn_check_payment"), max: 80 }),
    textInput("btn_cancel", "Botao cancelar", { value: getSetting(db, "btn_cancel"), max: 80 }),
  ]);
}

function channelsModal(db: DB): ModalBuilder {
  return modal("admin:modal:channels", "Canais e loja", [
    textInput("canal-loja", "ID do canal da loja", { value: getSetting(db, "store_channel_id"), max: 30 }),
    textInput("canal-logs", "ID do canal de logs", { value: getSetting(db, "log_channel_id"), max: 30 }),
    textInput("url-suporte", "URL de suporte (opcional)", { value: getSetting(db, "support_url"), max: 300 }),
    textInput("nome-loja", "Nome da loja", { value: getSetting(db, "store_name"), max: 80 }),
    textInput("expiracao-min", "Expiracao do Pix (minutos)", { value: getSetting(db, "pix_expiration_minutes"), max: 5 }),
  ]);
}

function adminRoleModal(db: DB): ModalBuilder {
  return modal("admin:modal:adminrole", "Cargo de administrador", [
    textInput("cargo-admin", "ID do cargo admin", { value: getSetting(db, "admin_role_id"), max: 30 }),
  ]);
}

function voiceModal(db: DB): ModalBuilder {
  return modal("admin:modal:voice", "Canal de voz 24/7", [
    textInput("canal-voz", "ID do canal de voz (vazio desativa)", {
      value: getSetting(db, "voice_channel_id"),
      max: 30,
    }),
  ]);
}

function storeImageModal(db: DB): ModalBuilder {
  const template = getTemplate(db, "store_home");
  return modal("admin:modal:store-image", "Imagem da loja", [
    textInput("imagem", "URL do banner/imagem (vazio remove)", { value: template?.image_url, max: 300 }),
    textInput("miniatura", "URL da miniatura (vazio remove)", { value: template?.thumbnail_url, max: 300 }),
  ]);
}

function orderLookupModal(): ModalBuilder {
  return modal("admin:modal:order-lookup", "Buscar pedido", [
    textInput("pedido", "ID publico (ex: PED-XXXXXXXX)", { required: true, max: 30 }),
  ]);
}

// ---------------------------- actions ----------------------------

function parsePrice(value: string): number | null {
  const normalized = value.replace(/[^\d,.-]/g, "").replace(",", ".");
  const n = Number(normalized);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
}

function optInt(value: string): number | null {
  const v = value.trim();
  if (!v) return null;
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function addKeysFlow(
  interaction: AdminInteraction | ModalSubmitInteraction,
  db: DB,
  variantId: number,
  rawKeys: string,
): Promise<void> {
  const variant = getVariantWithProduct(db, variantId);
  if (!variant) {
    await safeReply(interaction, { embeds: [sectionEmbed(db, "❌ Variacao nao encontrada", `ID ${variantId}`)] });
    return;
  }
  const keys = rawKeys
    .split(/[\r\n,;]+/)
    .map((k) => k.trim())
    .filter(Boolean);
  const result = addKeys(db, variantId, keys, interaction.user.id);
  addAdminLog(db, interaction.user.id, "keys_added", `variant=${variantId} added=${result.added} duplicates=${result.duplicates.length}`);
  await sendLog(interaction.client, db, "stock_added", "Keys adicionadas ao estoque.", [
    { name: "Variacao", value: `${variant.product_name} - ${variant.duration_label}`, inline: true },
    { name: "Adicionadas", value: String(result.added), inline: true },
    { name: "Duplicadas ignoradas", value: String(result.duplicates.length), inline: true },
    { name: "Por", value: `<@${interaction.user.id}>`, inline: true },
  ]);
  // Tenta entregar pedidos pagos que estavam aguardando estoque desta variacao.
  const pending = listRecentOrders(db, 100).filter(
    (o) => o.variant_id === variantId && ["paid", "delivery_failed"].includes(o.status),
  );
  let delivered = 0;
  for (const o of pending.slice(0, 10)) {
    const outcome = await deliverOrder(interaction.client, db, o.id);
    if (outcome.ok && !outcome.alreadyDelivered) delivered++;
  }
  await safeReply(interaction, {
    embeds: [
      sectionEmbed(
        db,
        "🔑 Keys adicionadas",
        `${result.added} key(s) adicionada(s) para **${variant.product_name} - ${variant.duration_label}**.\nDuplicadas ignoradas: ${result.duplicates.length}\nPedidos pendentes entregues agora: ${delivered}`,
      ),
    ],
    components: [backRow()],
  });
}

// ---------------------------- component router ----------------------------

export async function handleAdminComponent(
  interaction: ButtonInteraction | StringSelectMenuInteraction,
  db: DB,
): Promise<void> {
  if (!isAdmin(db, contextFrom(interaction))) {
    await deny(interaction);
    return;
  }
  if (interaction.customId.startsWith("admin:cm:")) {
    await handleMessageManagerComponent(interaction, db);
    return;
  }
  if (interaction.isButton() && interaction.customId.startsWith("admin:verify:")) {
    await handleVerificationAdminComponent(interaction, db);
    return;
  }
  if (interaction.customId.startsWith("admin:cart:")) {
    await handleCartAdminComponent(interaction, db);
    return;
  }
  if (interaction.customId.startsWith("admin:protect:")) {
    await handleProtectionAdminComponent(interaction, db, interaction.guild);
    return;
  }
  if (interaction.customId.startsWith("admin:ticket:")) {
    await handleTicketAdminComponent(interaction, db);
    return;
  }
  const parts = interaction.customId.split(":");
  const group = parts[1];
  const action = parts[2];
  const arg = parts[3];

  if (group === "main") {
    await respondAdmin(interaction, mainMenuView(db));
    return;
  }
  if (group === "menu" && interaction.isStringSelectMenu()) {
    const value = interaction.values[0];
    const views: Record<string, () => AdminPayload> = {
      products: () => productsSection(db),
      stock: () => stockSection(db),
      sales: () => salesSection(db),
      roles: () => rolesSection(db),
      messages: () => messagesSection(db),
      messages_manager: () => messageManagerListView(db),
      verification: () => verificationAdminView(db),
      carts: () => cartAdminView(db),
      protection: () => protectionAdminView(db, interaction.guild),
      tickets: () => ticketAdminView(db),
      settings: () => settingsSection(db),
      stats: () => statsView(db, "total", "admin:main"),
    };
    await respondAdmin(interaction, (views[value] ?? (() => mainMenuView(db)))());
    return;
  }
  if (group === "sec") {
    const views: Record<string, () => AdminPayload> = {
      products: () => productsSection(db),
      stock: () => stockSection(db),
      sales: () => salesSection(db),
      roles: () => rolesSection(db),
      messages: () => messagesSection(db),
      settings: () => settingsSection(db),
      stats: () => statsView(db, "total", "admin:main"),
    };
    await respondAdmin(interaction, (views[action] ?? (() => mainMenuView(db)))());
    return;
  }

  // products
  if (group === "prod") {
    if (action === "list") {
      await respondAdmin(interaction, productsSection(db, parts[3] === "inactive"));
      return;
    }
    if (action === "view" && interaction.isStringSelectMenu()) {
      await respondAdmin(interaction, productView(db, Number(interaction.values[0])));
      return;
    }
    if (action === "view" && arg) {
      await respondAdmin(interaction, productView(db, Number(arg)));
      return;
    }
    if (action === "add") {
      await interaction.showModal(productAddModal());
      return;
    }
    if (action === "edit" && arg) {
      await interaction.showModal(productEditModal(db, Number(arg)));
      return;
    }
    if (action === "toggle" && arg) {
      const product = getProduct(db, Number(arg));
      if (product) {
        updateProduct(db, product.id, { active: !product.active });
        addAdminLog(db, interaction.user.id, "product_toggled", `product=${product.id} active=${!product.active}`);
      }
      await respondAdmin(interaction, productView(db, Number(arg)));
      return;
    }
    if (action === "del" && arg) {
      const p = getProduct(db, Number(arg));
      await respondAdmin(interaction, {
        embeds: [
          sectionEmbed(
            db,
            "🗑️ Confirmar remocao",
            `Remover **${p?.name ?? arg}** e TODAS as suas duracoes e keys? Esta acao nao pode ser desfeita.`,
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`admin:prod:delc:${arg}`).setLabel("🗑️ Confirmar").setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`admin:prod:view:${arg}`).setLabel("Cancelar").setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
    if (action === "delc" && arg) {
      const id = Number(arg);
      try {
        deleteProduct(db, id);
        addAdminLog(db, interaction.user.id, "product_deleted", `product=${id}`);
        await sendLog(interaction.client, db, "admin_action", "Produto removido.", [
          { name: "Produto", value: `#${id}`, inline: true },
          { name: "Por", value: `<@${interaction.user.id}>`, inline: true },
        ]);
        await respondAdmin(interaction, productsSection(db));
      } catch {
        // Existe historico de vendas referenciando as variacoes: nao e possivel
        // apagar sem destruir registros financeiros. Desativa em vez disso.
        updateProduct(db, id, { active: false });
        addAdminLog(db, interaction.user.id, "product_deactivated", `product=${id} reason=has_orders`);
        await respondAdmin(interaction, {
          embeds: [
            sectionEmbed(
              db,
              "⚠️ Produto desativado (não excluído)",
              `O produto \`#${id}\` tem pedidos no histórico de vendas, e registros financeiros não podem ser apagados.\n\nEle foi **desativado**: sai da loja e pode ser reativado a qualquer momento.`,
            ),
          ],
          components: [
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder().setCustomId(`admin:prod:view:${id}`).setLabel("⬅️ Voltar ao produto").setStyle(ButtonStyle.Secondary),
            ),
          ],
        });
      }
      return;
    }
  }

  // variants
  if (group === "var") {
    if (action === "view" && interaction.isStringSelectMenu()) {
      await respondAdmin(interaction, variantView(db, Number(interaction.values[0])));
      return;
    }
    if (action === "add" && arg) {
      await interaction.showModal(variantAddModal(Number(arg)));
      return;
    }
    if (action === "price" && arg) {
      await interaction.showModal(variantPriceModal(db, Number(arg)));
      return;
    }
    if (action === "role" && arg) {
      await interaction.showModal(variantRoleModal(db, Number(arg)));
      return;
    }
    if (action === "toggle" && arg) {
      const variant = getVariant(db, Number(arg));
      if (variant) {
        updateVariant(db, variant.id, { active: !variant.active });
        addAdminLog(db, interaction.user.id, "variant_toggled", `variant=${variant.id} active=${!variant.active}`);
      }
      await respondAdmin(interaction, variantView(db, Number(arg)));
      return;
    }
    if (action === "del" && arg) {
      const v = getVariantWithProduct(db, Number(arg));
      await respondAdmin(interaction, {
        embeds: [
          sectionEmbed(
            db,
            "🗑️ Confirmar remocao",
            `Remover a duracao **${v?.duration_label ?? arg}** de **${v?.product_name ?? "?"}**? As keys dela tambem serao removidas.`,
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`admin:var:delc:${arg}`).setLabel("🗑️ Confirmar").setStyle(ButtonStyle.Danger),
            new ButtonBuilder().setCustomId(`admin:prod:view:${v?.product_id ?? 0}`).setLabel("Cancelar").setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
    if (action === "delc" && arg) {
      const v = getVariant(db, Number(arg));
      let deleted = true;
      try {
        deleteVariant(db, Number(arg));
        addAdminLog(db, interaction.user.id, "variant_deleted", `variant=${arg}`);
        await sendLog(interaction.client, db, "admin_action", "Duracao removida.", [
          { name: "Variacao", value: `#${arg}`, inline: true },
          { name: "Por", value: `<@${interaction.user.id}>`, inline: true },
        ]);
      } catch {
        deleted = false;
        updateVariant(db, Number(arg), { active: false });
        addAdminLog(db, interaction.user.id, "variant_deactivated", `variant=${arg} reason=has_orders`);
      }
      if (!deleted) {
        await respondAdmin(interaction, {
          embeds: [
            sectionEmbed(
              db,
              "⚠️ Duração desativada (não excluída)",
              `A duração \`#${arg}\` tem pedidos no histórico de vendas, e registros financeiros não podem ser apagados.\n\nEla foi **desativada**: sai da loja e pode ser reativada depois.`,
            ),
          ],
          components: [
            new ActionRowBuilder<ButtonBuilder>().addComponents(
              new ButtonBuilder().setCustomId(`admin:var:view:${arg}`).setLabel("⬅️ Voltar à duração").setStyle(ButtonStyle.Secondary),
            ),
          ],
        });
        return;
      }
      await respondAdmin(interaction, v ? productView(db, v.product_id) : productsSection(db));
      return;
    }
  }

  // stock
  if (group === "stock") {
    if (action === "prod" && interaction.isStringSelectMenu()) {
      await respondAdmin(interaction, stockVariantsView(db, Number(interaction.values[0])));
      return;
    }
    if (action === "variant" && interaction.isStringSelectMenu()) {
      await respondAdmin(interaction, stockVariantView(db, Number(interaction.values[0])));
      return;
    }
  }

  // keys
  if (group === "keys" && action === "add" && arg) {
    await interaction.showModal(keysAddModal(Number(arg)));
    return;
  }

  // roles
  if (group === "role" && action === "pick" && interaction.isStringSelectMenu()) {
    await interaction.showModal(variantRoleModal(db, Number(interaction.values[0])));
    return;
  }

  // messages
  if (group === "msg") {
    if (action === "pick" && interaction.isStringSelectMenu()) {
      await respondAdmin(interaction, templateView(db, interaction.values[0]));
      return;
    }
    if (action === "content" && arg) {
      await interaction.showModal(templateContentModal(db, arg));
      return;
    }
    if (action === "images" && arg) {
      await interaction.showModal(templateImagesModal(db, arg));
      return;
    }
    if (action === "footer" && arg) {
      await interaction.showModal(templateFooterModal(db, arg));
      return;
    }
    if (action === "buttons") {
      await interaction.showModal(buttonsEditModal(db));
      return;
    }
  }

  // sales
  if (group === "sales") {
    if (action === "period" && interaction.isStringSelectMenu()) {
      await respondAdmin(interaction, statsView(db, interaction.values[0] as PeriodKey));
      return;
    }
    if (action === "recent") {
      await respondAdmin(interaction, salesHistoryView(db, "total"));
      return;
    }
    if (action === "lookup") {
      await interaction.showModal(orderLookupModal());
      return;
    }
  }

  // stats
  if (group === "stats" && action === "period" && interaction.isStringSelectMenu()) {
    await respondAdmin(interaction, statsView(db, interaction.values[0] as PeriodKey, "admin:main"));
    return;
  }

  // orders
  if (group === "order") {
    if (action === "view" && arg) {
      await respondAdmin(interaction, orderView(db, arg));
      return;
    }
    if (action === "view" && interaction.isStringSelectMenu()) {
      await respondAdmin(interaction, orderView(db, interaction.values[0]));
      return;
    }
    if (action === "resend" && arg) {
      await respondAdmin(interaction, {
        embeds: [
          sectionEmbed(
            db,
            "📩 Reenviar key",
            `Reenviar a key do pedido \`${arg}\` para o comprador? O reenvio vai APENAS para quem comprou.`,
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`admin:order:resendc:${arg}`).setLabel("📩 Confirmar reenvio").setStyle(ButtonStyle.Primary),
            new ButtonBuilder().setCustomId(`admin:order:view:${arg}`).setLabel("Cancelar").setStyle(ButtonStyle.Secondary),
          ),
        ],
      });
      return;
    }
    if (action === "resendc" && arg) {
      const order = getOrderByPublicId(db, arg);
      if (!order) {
        await respondAdmin(interaction, orderView(db, arg));
        return;
      }
      await interaction.deferUpdate();
      const outcome = await deliverOrder(interaction.client, db, order.id, { forceResend: true });
      addAdminLog(db, interaction.user.id, "key_resent", `order=${arg} ok=${outcome.ok}`);
      await interaction.editReply({
        embeds: [
          sectionEmbed(
            db,
            outcome.ok ? "📩 Key reenviada" : "⚠️ Falha no reenvio",
            outcome.ok ? `Key do pedido \`${arg}\` reenviada na DM do comprador.` : `Erro: ${outcome.error ?? "desconhecido"}`,
          ),
        ],
        components: [
          new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`admin:order:view:${arg}`).setLabel("⬅️ Voltar ao pedido").setStyle(ButtonStyle.Secondary),
          ),
        ],
      } as never);
      return;
    }
  }

  // settings
  if (group === "cfg") {
    if (action === "channels") {
      await interaction.showModal(channelsModal(db));
      return;
    }
    if (action === "adminrole") {
      await interaction.showModal(adminRoleModal(db));
      return;
    }
    if (action === "voice") {
      await interaction.showModal(voiceModal(db));
      return;
    }
    if (action === "image") {
      await interaction.showModal(storeImageModal(db));
      return;
    }
    if (action === "pause") {
      const paused = getSetting(db, "sales_paused") === "1";
      setSetting(db, "sales_paused", paused ? "0" : "1");
      addAdminLog(db, interaction.user.id, "sales_toggle", paused ? "resumed" : "paused");
      await respondAdmin(interaction, settingsSection(db));
      return;
    }
    if (action === "publish") {
      const channelId = getSetting(db, "store_channel_id");
      if (!channelId) {
        await respondAdmin(interaction, {
          embeds: [sectionEmbed(db, "❌ Canal da loja nao configurado", "Defina o canal da loja em **Canais / Loja** primeiro.")],
          components: [backRow()],
        });
        return;
      }
      const guild = interaction.guild;
      const channel = guild ? await guild.channels.fetch(channelId).catch(() => null) : null;
      if (!channel || !channel.isTextBased() || !("send" in channel)) {
        await respondAdmin(interaction, {
          embeds: [sectionEmbed(db, "❌ Falha ao publicar", "Canal invalido ou inacessivel. Verifique o canal configurado.")],
          components: [backRow()],
        });
        return;
      }
      const me = guild?.members.me;
      const perms = me && "permissionsFor" in channel ? channel.permissionsFor(me) : null;
      const missing: string[] = [];
      if (perms) {
        if (!perms.has(PermissionFlagsBits.ViewChannel)) missing.push("Ver Canal");
        if (!perms.has(PermissionFlagsBits.SendMessages)) missing.push("Enviar Mensagens");
        if (!perms.has(PermissionFlagsBits.EmbedLinks)) missing.push("Inserir Links");
      }
      if (missing.length > 0) {
        await respondAdmin(interaction, {
          embeds: [
            sectionEmbed(
              db,
              "❌ Sem permissao no canal",
              `O bot nao pode publicar em <#${channelId}>.\n\n**Permissoes faltando:** ${missing.join(", ")}\n\nAjuste em **Editar Canal → Permissoes** (permita para o cargo do bot) ou troque o canal da loja em **Configuracoes → Canais**.\n\n_Dica: o cargo do bot tambem precisa de **Gerenciar Cargos** para entregar os cargos das compras._`,
            ),
          ],
          components: [backRow()],
        });
        return;
      }
      try {
        const view = homeView(db, null);
        await channel.send({ embeds: view.embeds, components: view.components });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await respondAdmin(interaction, {
          embeds: [
            sectionEmbed(
              db,
              "❌ Falha ao publicar",
              `O Discord recusou o envio em <#${channelId}>.\n\n**Motivo:** ${message.slice(0, 300)}`,
            ),
          ],
          components: [backRow()],
        });
        return;
      }
      addAdminLog(db, interaction.user.id, "storefront_published", `channel=${channelId}`);
      await respondAdmin(interaction, {
        embeds: [sectionEmbed(db, "📢 Loja publicada", `Painel da loja enviado em <#${channelId}>.`)],
        components: [backRow()],
      });
      return;
    }
    if (action === "expiry") {
      const enabled = getSetting(db, "role_expiry_enabled") === "1";
      setSetting(db, "role_expiry_enabled", enabled ? "0" : "1");
      addAdminLog(db, interaction.user.id, "role_expiry_toggle", enabled ? "off" : "on");
      await respondAdmin(interaction, settingsSection(db));
      return;
    }
  }

  // fallback
  await respondAdmin(interaction, mainMenuView(db));
}

// ---------------------------- modal router ----------------------------

export async function handleAdminModal(interaction: ModalSubmitInteraction, db: DB): Promise<void> {
  if (!isAdmin(db, contextFrom(interaction))) {
    await deny(interaction);
    return;
  }
  if (interaction.customId.startsWith("admin:modal:cm-")) {
    await handleMessageManagerModal(interaction, db);
    return;
  }
  if (interaction.customId.startsWith("admin:modal:verify-")) {
    await handleVerificationAdminModal(interaction, db);
    return;
  }
  if (interaction.customId.startsWith("admin:modal:cart-")) {
    await handleCartAdminModal(interaction, db);
    return;
  }
  if (interaction.customId.startsWith("admin:modal:protect-")) {
    await handleProtectionAdminModal(interaction, db);
    return;
  }
  if (interaction.customId.startsWith("admin:modal:ticket-")) {
    await handleTicketAdminModal(interaction, db);
    return;
  }
  const parts = interaction.customId.split(":");
  const action = parts[2];
  const arg = parts[3];

  if (action === "product-add") {
    const name = interaction.fields.getTextInputValue("nome").trim();
    const description = interaction.fields.getTextInputValue("descricao").trim();
    const category = interaction.fields.getTextInputValue("categoria").trim() || "Geral";
    const image = interaction.fields.getTextInputValue("imagem").trim() || null;
    try {
      const product = createProduct(db, { name, description, category, imageUrl: image });
      addAdminLog(db, interaction.user.id, "product_created", `product=${product.id} name=${product.name}`);
      await safeReply(interaction, productView(db, product.id));
    } catch {
      await safeReply(interaction, { embeds: [sectionEmbed(db, "❌ Erro", "Ja existe um produto com esse nome.")] });
    }
    return;
  }

  if (action === "product-edit" && arg) {
    const id = Number(arg);
    updateProduct(db, id, {
      name: interaction.fields.getTextInputValue("nome").trim(),
      description: interaction.fields.getTextInputValue("descricao").trim(),
      category: interaction.fields.getTextInputValue("categoria").trim() || "Geral",
      imageUrl: interaction.fields.getTextInputValue("imagem").trim() || null,
    });
    addAdminLog(db, interaction.user.id, "product_edited", `product=${id}`);
    await safeReply(interaction, productView(db, id));
    return;
  }

  if (action === "variant-add" && arg) {
    const productId = Number(arg);
    const preco = parsePrice(interaction.fields.getTextInputValue("preco"));
    const duracao = interaction.fields.getTextInputValue("duracao").trim();
    if (preco === null) {
      await safeReply(interaction, { embeds: [sectionEmbed(db, "❌ Erro", "Preco invalido.")] });
      return;
    }
    const product = getProduct(db, productId);
    if (!product) {
      await safeReply(interaction, {
        embeds: [
          sectionEmbed(
            db,
            "❌ Produto nao existe mais",
            "Esse produto foi removido. Abra o painel novamente (/painel-admin) para ver os produtos atuais.",
          ),
        ],
      });
      return;
    }
    // Se a duracao ja existe: informa (ativa) ou reaproveita (inativa), sem erro.
    const existing = listVariantsByProduct(db, productId).find((v) => v.duration_label === duracao);
    if (existing) {
      if (existing.active) {
        await safeReply(interaction, {
          ...variantView(db, existing.id),
          embeds: [
            variantView(db, existing.id).embeds[0].setTitle(`ℹ️ A duração "${duracao}" já existe`),
          ],
        });
        return;
      }
      updateVariant(db, existing.id, {
        active: true,
        priceCents: preco,
        durationDays: optInt(interaction.fields.getTextInputValue("dias")),
        roleId: interaction.fields.getTextInputValue("cargo").trim() || null,
        roleExpiresDays: optInt(interaction.fields.getTextInputValue("validade-cargo")),
      });
      addAdminLog(db, interaction.user.id, "variant_reactivated", `variant=${existing.id} product=${productId}`);
      await safeReply(interaction, {
        ...variantView(db, existing.id),
        embeds: [variantView(db, existing.id).embeds[0].setTitle(`♻️ Duração "${duracao}" reativada com os novos dados`)],
      });
      return;
    }
    try {
      const variant = createVariant(db, {
        productId,
        durationLabel: duracao,
        durationDays: optInt(interaction.fields.getTextInputValue("dias")),
        priceCents: preco,
        roleId: interaction.fields.getTextInputValue("cargo").trim() || null,
        roleExpiresDays: optInt(interaction.fields.getTextInputValue("validade-cargo")),
      });
      addAdminLog(db, interaction.user.id, "variant_created", `variant=${variant.id} product=${productId}`);
      await safeReply(interaction, variantView(db, variant.id));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      await safeReply(interaction, {
        embeds: [
          sectionEmbed(
            db,
            "❌ Erro ao criar duração",
            `Não foi possível criar: ${detail.slice(0, 300)}`,
          ),
        ],
      });
    }
    return;
  }

  if (action === "variant-price" && arg) {
    const id = Number(arg);
    const preco = parsePrice(interaction.fields.getTextInputValue("preco"));
    if (preco === null) {
      await safeReply(interaction, { embeds: [sectionEmbed(db, "❌ Erro", "Preco invalido.")] });
      return;
    }
    updateVariant(db, id, { priceCents: preco });
    addAdminLog(db, interaction.user.id, "variant_price", `variant=${id} price=${preco}`);
    await safeReply(interaction, variantView(db, id));
    return;
  }

  if (action === "variant-role" && arg) {
    const id = Number(arg);
    updateVariant(db, id, {
      roleId: interaction.fields.getTextInputValue("cargo").trim() || null,
      roleExpiresDays: optInt(interaction.fields.getTextInputValue("validade")),
    });
    addAdminLog(db, interaction.user.id, "variant_role", `variant=${id}`);
    await safeReply(interaction, variantView(db, id));
    return;
  }

  if (action === "keys-add" && arg) {
    await addKeysFlow(interaction, db, Number(arg), interaction.fields.getTextInputValue("keys"));
    return;
  }

  if (action === "template-content" && arg) {
    updateTemplate(db, arg, {
      title: interaction.fields.getTextInputValue("titulo").trim() || null,
      description: interaction.fields.getTextInputValue("descricao"),
      color: interaction.fields.getTextInputValue("cor").trim() || null,
    });
    addAdminLog(db, interaction.user.id, "template_edited", `template=${arg} part=content`);
    await safeReply(interaction, templateView(db, arg));
    return;
  }

  if (action === "template-images" && arg) {
    updateTemplate(db, arg, {
      imageUrl: interaction.fields.getTextInputValue("imagem").trim() || null,
      thumbnailUrl: interaction.fields.getTextInputValue("miniatura").trim() || null,
    });
    addAdminLog(db, interaction.user.id, "template_edited", `template=${arg} part=images`);
    await safeReply(interaction, templateView(db, arg));
    return;
  }

  if (action === "template-footer" && arg) {
    updateTemplate(db, arg, {
      footer: interaction.fields.getTextInputValue("rodape").trim() || null,
    });
    addAdminLog(db, interaction.user.id, "template_edited", `template=${arg} part=footer`);
    await safeReply(interaction, templateView(db, arg));
    return;
  }

  if (action === "buttons-edit") {
    for (const key of ["btn_buy", "btn_back", "btn_receive", "btn_check_payment", "btn_cancel"]) {
      const value = interaction.fields.getTextInputValue(key).trim();
      if (value) setSetting(db, key, value);
    }
    addAdminLog(db, interaction.user.id, "buttons_edited", "button labels");
    await safeReply(interaction, messagesSection(db));
    return;
  }

  if (action === "store-image") {
    const image = interaction.fields.getTextInputValue("imagem").trim();
    const thumbnail = interaction.fields.getTextInputValue("miniatura").trim();
    updateTemplate(db, "store_home", {
      imageUrl: image || null,
      thumbnailUrl: thumbnail || null,
    });
    addAdminLog(db, interaction.user.id, "store_image", `image=${image ? "set" : "removed"} thumb=${thumbnail ? "set" : "removed"}`);
    await safeReply(interaction, settingsSection(db));
    return;
  }

  if (action === "channels") {
    const storeChannel = interaction.fields.getTextInputValue("canal-loja").trim();
    const logChannel = interaction.fields.getTextInputValue("canal-logs").trim();
    const support = interaction.fields.getTextInputValue("url-suporte").trim();
    const name = interaction.fields.getTextInputValue("nome-loja").trim();
    const expiration = interaction.fields.getTextInputValue("expiracao-min").trim();
    if (storeChannel) setSetting(db, "store_channel_id", storeChannel);
    if (logChannel) setSetting(db, "log_channel_id", logChannel);
    setSetting(db, "support_url", support);
    if (name) setSetting(db, "store_name", name);
    if (expiration) {
      const minutes = Number(expiration);
      if (Number.isInteger(minutes) && minutes >= 1 && minutes <= 1440) {
        setSetting(db, "pix_expiration_minutes", String(minutes));
      }
    }
    addAdminLog(db, interaction.user.id, "settings_channels", `store=${storeChannel} log=${logChannel}`);
    await safeReply(interaction, settingsSection(db));
    return;
  }

  if (action === "adminrole") {
    const role = interaction.fields.getTextInputValue("cargo-admin").trim();
    setSetting(db, "admin_role_id", role);
    addAdminLog(db, interaction.user.id, "settings_admin_role", `role=${role}`);
    await safeReply(interaction, settingsSection(db));
    return;
  }

  if (action === "voice") {
    const value = interaction.fields.getTextInputValue("canal-voz").trim();
    if (value && !/^\d{5,25}$/.test(value)) {
      await safeReply(interaction, {
        embeds: [sectionEmbed(db, "❌ ID invalido", "O ID do canal de voz deve conter apenas numeros.")],
      });
      return;
    }
    setSetting(db, "voice_channel_id", value);
    getActiveVoiceKeeper()?.syncNow();
    addAdminLog(db, interaction.user.id, "settings_voice_channel", `channel=${value || "none"}`);
    await safeReply(interaction, settingsSection(db));
    return;
  }

  if (action === "order-lookup") {
    const publicId = interaction.fields.getTextInputValue("pedido").trim().toUpperCase();
    await safeReply(interaction, orderView(db, publicId));
    return;
  }

  await safeReply(interaction, mainMenuView(db));
}

// ---------------------------- slash commands ----------------------------

export async function handleAdminCommand(
  interaction: ChatInputCommandInteraction,
  db: DB,
): Promise<void> {
  if (!isAdmin(db, contextFrom(interaction))) {
    await deny(interaction);
    return;
  }
  const cmd = interaction.commandName;

  if (cmd === "painel-admin") {
    await interaction.reply({ ...mainMenuView(db), flags: MessageFlags.Ephemeral } as never);
    return;
  }

  if (cmd === "configurar-loja") {
    const storeChannel = interaction.options.getChannel("canal-loja");
    const logChannel = interaction.options.getChannel("canal-logs");
    const adminRole = interaction.options.getRole("cargo-admin");
    const voiceChannel = interaction.options.getChannel("canal-voz");
    const storeName = interaction.options.getString("nome-loja");
    const expMinutes = interaction.options.getInteger("expiracao-min");
    const changes: string[] = [];
    if (storeChannel) {
      setSetting(db, "store_channel_id", storeChannel.id);
      changes.push(`canal da loja: <#${storeChannel.id}>`);
    }
    if (logChannel) {
      setSetting(db, "log_channel_id", logChannel.id);
      changes.push(`canal de logs: <#${logChannel.id}>`);
    }
    if (adminRole) {
      setSetting(db, "admin_role_id", adminRole.id);
      changes.push(`cargo admin: <@&${adminRole.id}>`);
    }
    if (voiceChannel) {
      setSetting(db, "voice_channel_id", voiceChannel.id);
      changes.push(`canal de voz 24/7: <#${voiceChannel.id}>`);
      getActiveVoiceKeeper()?.syncNow();
    }
    if (storeName) {
      setSetting(db, "store_name", storeName);
      changes.push(`nome da loja: **${storeName}**`);
    }
    if (expMinutes) {
      setSetting(db, "pix_expiration_minutes", String(expMinutes));
      changes.push(`expiracao do Pix: **${expMinutes} minuto(s)**`);
    }
    if (changes.length > 0) {
      addAdminLog(db, interaction.user.id, "settings_updated", changes.join("; "));
      await interaction.reply({
        embeds: [sectionEmbed(db, "✅ Configuracoes atualizadas", changes.join("\n"))],
        flags: MessageFlags.Ephemeral,
      });
    } else {
      await interaction.reply({ ...settingsSection(db), flags: MessageFlags.Ephemeral } as never);
    }
    return;
  }

  if (cmd === "adicionar-produto") {
    await interaction.showModal(productAddModal());
    return;
  }

  if (cmd === "remover-produto") {
    const id = interaction.options.getInteger("id", true);
    const p = getProduct(db, id);
    await interaction.reply({
      embeds: [sectionEmbed(db, "🗑️ Confirmar remocao", `Remover **${p?.name ?? id}** e todas as suas duracoes/keys?`)],
      components: [
        new ActionRowBuilder<ButtonBuilder>().addComponents(
          new ButtonBuilder().setCustomId(`admin:prod:delc:${id}`).setLabel("🗑️ Confirmar").setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId(`admin:prod:view:${id}`).setLabel("Cancelar").setStyle(ButtonStyle.Secondary),
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (cmd === "editar-produto") {
    await interaction.showModal(productEditModal(db, interaction.options.getInteger("id", true)));
    return;
  }

  if (cmd === "adicionar-keys") {
    const variantId = interaction.options.getInteger("variacao", true);
    const keys = interaction.options.getString("keys", true);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await addKeysFlow(interaction, db, variantId, keys);
    return;
  }

  if (cmd === "consultar-estoque") {
    const summary = listStockSummary(db);
    const lines = summary.length
      ? summary
          .map(
            (s) =>
              `\`#${s.variant_id}\` **${s.product_name}** • ${s.duration_label} • ${formatBRL(s.price_cents)}\n   └ ${s.available} disponiveis • ${s.reserved} reservadas • ${s.delivered} entregues`,
          )
          .join("\n")
      : "Nenhuma variacao cadastrada.";
    await interaction.reply({
      embeds: [sectionEmbed(db, "🔑 Estoque", lines)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (cmd === "editar-preco") {
    const variantId = interaction.options.getInteger("variacao", true);
    const price = Math.round(interaction.options.getNumber("preco", true) * 100);
    updateVariant(db, variantId, { priceCents: price });
    addAdminLog(db, interaction.user.id, "variant_price", `variant=${variantId} price=${price}`);
    await interaction.reply({
      embeds: [sectionEmbed(db, "✅ Preco atualizado", `Variacao \`#${variantId}\` agora custa **${formatBRL(price)}**.`)],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (cmd === "configurar-cargo") {
    const variantId = interaction.options.getInteger("variacao", true);
    const role = interaction.options.getRole("cargo");
    const days = interaction.options.getInteger("validade-dias");
    updateVariant(db, variantId, { roleId: role?.id ?? null, roleExpiresDays: days ?? null });
    addAdminLog(db, interaction.user.id, "variant_role", `variant=${variantId} role=${role?.id ?? "none"}`);
    await interaction.reply({
      embeds: [
        sectionEmbed(
          db,
          "✅ Cargo atualizado",
          `Variacao \`#${variantId}\`: cargo ${role ? `<@&${role.id}>` : "removido"}, validade ${days ? `${days} dia(s)` : "sem expiracao"}.`,
        ),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  if (cmd === "configurar-mensagem") {
    const tipo = interaction.options.getString("tipo", true);
    await interaction.reply({ ...templateView(db, tipo), flags: MessageFlags.Ephemeral } as never);
    return;
  }

  if (cmd === "consultar-vendas") {
    const periodo = (interaction.options.getString("periodo") ?? "total") as PeriodKey;
    await interaction.reply({ ...statsView(db, periodo, "admin:main"), flags: MessageFlags.Ephemeral } as never);
    return;
  }

  if (cmd === "consultar-pedido") {
    const publicId = interaction.options.getString("pedido", true).trim().toUpperCase();
    await interaction.reply({ ...orderView(db, publicId), flags: MessageFlags.Ephemeral } as never);
    return;
  }

  if (cmd === "reenviar-key") {
    const publicId = interaction.options.getString("pedido", true).trim().toUpperCase();
    const order = getOrderByPublicId(db, publicId);
    if (!order) {
      await interaction.reply({
        embeds: [sectionEmbed(db, "❌ Pedido nao encontrado", `\`${publicId}\``)],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const outcome = await deliverOrder(interaction.client, db, order.id, { forceResend: true });
    addAdminLog(db, interaction.user.id, "key_resent", `order=${publicId} ok=${outcome.ok}`);
    await interaction.editReply({
      embeds: [
        sectionEmbed(
          db,
          outcome.ok ? "📩 Key reenviada" : "⚠️ Falha no reenvio",
          outcome.ok ? `Key do pedido \`${publicId}\` reenviada na DM do comprador.` : `Erro: ${outcome.error ?? "desconhecido"}`,
        ),
      ],
    });
    return;
  }

  if (cmd === "adicionar-estoque") {
    const variantId = interaction.options.getInteger("variacao", true);
    await interaction.showModal(keysAddModal(variantId));
    return;
  }

  if (cmd === "pausar-vendas") {
    const pause = interaction.options.getBoolean("pausar", true);
    setSetting(db, "sales_paused", pause ? "1" : "0");
    addAdminLog(db, interaction.user.id, "sales_toggle", pause ? "paused" : "resumed");
    await interaction.reply({
      embeds: [
        sectionEmbed(db, pause ? "⏸️ Vendas pausadas" : "▶️ Vendas reativadas", pause ? "Nenhuma nova compra sera aceita." : "A loja voltou a aceitar compras."),
      ],
      flags: MessageFlags.Ephemeral,
    });
    return;
  }

  logger.warn(`Comando admin nao tratado: ${cmd}`);
}
