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
import {
  createCustomMessage,
  getCustomMessage,
  listCustomMessages,
  updateCustomMessage,
} from "../../db/repositories/custom-messages";
import {
  buttonsToInput,
  deleteCustomMessageEverywhere,
  parseButtons,
  parseButtonsInput,
  publishCustomMessage,
  serializeButtons,
  unpublishCustomMessage,
  updateCustomMessageAndSync,
} from "../../services/custom-message-service";
import { addAdminLog } from "../../db/repositories/logs";
import { formatDate } from "../../utils/time";

type MMInteraction = ButtonInteraction | StringSelectMenuInteraction;

interface MMPayload {
  embeds: EmbedBuilder[];
  components?: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[];
}

const COLOR = 0x5865f2;

// ---------------------------- helpers ----------------------------

function embed(title: string, description: string): EmbedBuilder {
  return new EmbedBuilder().setTitle(title).setDescription(description.slice(0, 4000)).setColor(COLOR).setTimestamp(new Date());
}

async function respond(interaction: MMInteraction, payload: MMPayload): Promise<void> {
  if (interaction.message.flags.has(MessageFlags.Ephemeral)) {
    await interaction.update(payload as never);
  } else {
    await interaction.reply({ ...payload, flags: MessageFlags.Ephemeral } as never);
  }
}

function backRow(customId = "admin:main"): ActionRowBuilder<ButtonBuilder> {
  return new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setCustomId(customId).setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
  );
}

function modal(customId: string, title: string, inputs: TextInputBuilder[]): ModalBuilder {
  const m = new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45));
  for (const input of inputs.slice(0, 5)) m.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
  return m;
}

function input(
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

// ---------------------------- views ----------------------------

export function messageManagerListView(db: DB, notice?: string): MMPayload {
  const rows = listCustomMessages(db);
  const lines = rows.length
    ? rows.map(
        (r) =>
          `\`#${r.id}\` **${r.name}** • ${r.target_channel_id ? `<#${r.target_channel_id}>` : "sem canal"} • ${r.message_id ? "✅ publicada" : "⚪ não publicada"}${r.auto_sync ? " • 🔁 auto" : " • ✋ manual"}`,
      )
    : ["Nenhuma mensagem cadastrada."];
  const description = [notice ? `${notice}\n` : "", ...lines, "", "Selecione uma mensagem para editar, publicar ou excluir."].filter(Boolean).join("\n");
  const components: ActionRowBuilder<ButtonBuilder | StringSelectMenuBuilder>[] = [];
  if (rows.length > 0) {
    components.push(
      new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId("admin:cm:view")
          .setPlaceholder("Selecionar mensagem")
          .addOptions(
            rows.slice(0, 25).map((r) =>
              new StringSelectMenuOptionBuilder()
                .setLabel(r.name.slice(0, 100))
                .setValue(String(r.id))
                .setDescription(
                  `${r.target_channel_id ? "Canal definido" : "Sem canal"} • ${r.message_id ? "Publicada" : "Não publicada"}`.slice(0, 100),
                ),
            ),
          ),
      ),
    );
  }
  components.push(
    new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId("admin:cm:new").setLabel("➕ Nova mensagem").setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId("admin:main").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
    ),
  );
  return { embeds: [embed("📨 Gerenciador de Mensagens", description)], components };
}

export function messageManagerDetailView(db: DB, id: number, notice?: string): MMPayload {
  const row = getCustomMessage(db, id);
  if (!row) return messageManagerListView(db, "❌ Mensagem não encontrada.");
  const buttons = parseButtons(row.buttons_json);
  const lines = [
    notice ? `${notice}\n` : "",
    `**Canal de destino:** ${row.target_channel_id ? `<#${row.target_channel_id}>` : "não definido"}`,
    `**Publicada:** ${row.message_id ? `✅ sim${row.published_at ? ` (${formatDate(row.published_at)})` : ""}` : "❌ não"}`,
    `**Modo:** ${row.auto_sync ? "🔁 atualização automática ao salvar" : "✋ atualização manual pelo painel"}`,
    "",
    `**Título:** ${row.title ?? "—"}`,
    `**Descrição:** ${row.description.slice(0, 400) || "—"}`,
    `**Cor:** ${row.color ?? "padrão"} • **Imagem:** ${row.image_url ?? "—"}`,
    `**Miniatura:** ${row.thumbnail_url ?? "—"} • **Rodapé:** ${row.footer ?? "—"}`,
    `**Botões:** ${buttons.length ? buttons.map((b) => `${b.emoji ?? ""}[${b.label}](${b.url ?? "loja"})`).join(" ") : "nenhum"}`,
  ];
  return {
    embeds: [
      embed(
        `📨 ${row.name}`,
        lines.filter(Boolean).join("\n"),
      ),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`admin:cm:edit:content:${row.id}`).setLabel("✏️ Conteúdo").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`admin:cm:edit:images:${row.id}`).setLabel("🖼️ Imagens").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`admin:cm:edit:footer:${row.id}`).setLabel("📎 Rodapé").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`admin:cm:edit:buttons:${row.id}`).setLabel("🔘 Botões").setStyle(ButtonStyle.Primary),
        new ButtonBuilder().setCustomId(`admin:cm:edit:channel:${row.id}`).setLabel("📺 Canal").setStyle(ButtonStyle.Primary),
      ),
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(`admin:cm:publish:${row.id}`)
          .setLabel(row.message_id ? "📤 Atualizar" : "📤 Publicar")
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(`admin:cm:unpublish:${row.id}`)
          .setLabel("📥 Despublicar")
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(!row.message_id),
        new ButtonBuilder()
          .setCustomId(`admin:cm:toggle:${row.id}`)
          .setLabel(row.auto_sync ? "🔁 Auto: ON" : "✋ Auto: OFF")
          .setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(`admin:cm:delete:${row.id}`).setLabel("🗑️ Excluir").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId("admin:cm:list").setLabel("⬅️ Voltar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

function deleteConfirmView(db: DB, id: number): MMPayload {
  const row = getCustomMessage(db, id);
  return {
    embeds: [
      embed(
        "🗑️ Confirmar exclusão",
        `Excluir **${row?.name ?? id}**?\n\nA mensagem publicada no Discord (se existir) também será removida, mas **apenas a que o bot publicou**. Esta ação não pode ser desfeita.`,
      ),
    ],
    components: [
      new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder().setCustomId(`admin:cm:deletec:${id}`).setLabel("🗑️ Confirmar").setStyle(ButtonStyle.Danger),
        new ButtonBuilder().setCustomId(`admin:cm:view:${id}`).setLabel("Cancelar").setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

// ---------------------------- modals ----------------------------

function newModal(): ModalBuilder {
  return modal("admin:modal:cm-new", "Nova mensagem", [
    input("nome", "Nome (ex: Regras)", { required: true, max: 60 }),
    input("titulo", "Título", { max: 256 }),
    input("descricao", "Descrição", { paragraph: true, max: 4000 }),
    input("cor", "Cor hex (ex: #5865F2)", { max: 7 }),
    input("canal", "ID do canal do Discord", { max: 30 }),
  ]);
}

function contentModal(db: DB, id: number): ModalBuilder {
  const row = getCustomMessage(db, id);
  return modal(`admin:modal:cm-content:${id}`, `Conteúdo: ${row?.name ?? id}`, [
    input("titulo", "Título", { value: row?.title, max: 256 }),
    input("descricao", "Descrição", { value: row?.description, paragraph: true, max: 4000 }),
    input("cor", "Cor hex (ex: #5865F2)", { value: row?.color, max: 7 }),
  ]);
}

function imagesModal(db: DB, id: number): ModalBuilder {
  const row = getCustomMessage(db, id);
  return modal(`admin:modal:cm-images:${id}`, `Imagens: ${row?.name ?? id}`, [
    input("imagem", "URL da imagem", { value: row?.image_url, max: 300 }),
    input("miniatura", "URL da miniatura", { value: row?.thumbnail_url, max: 300 }),
  ]);
}

function footerModal(db: DB, id: number): ModalBuilder {
  const row = getCustomMessage(db, id);
  return modal(`admin:modal:cm-footer:${id}`, `Rodapé: ${row?.name ?? id}`, [
    input("rodape", "Rodapé", { value: row?.footer, max: 2000 }),
  ]);
}

function buttonsModal(db: DB, id: number): ModalBuilder {
  const row = getCustomMessage(db, id);
  return modal(`admin:modal:cm-buttons:${id}`, `Botões: ${row?.name ?? id}`, [
    input(
      "botoes",
      "Um por linha: Rótulo | link/loja | emoji",
      {
        value: row ? buttonsToInput(parseButtons(row.buttons_json)) : "",
        paragraph: true,
        max: 1000,
        placeholder: "Abrir loja | loja | 🛍️\nSuporte | https://discord.gg/exemplo | 🎧",
      },
    ),
  ]);
}

function channelModal(db: DB, id: number): ModalBuilder {
  const row = getCustomMessage(db, id);
  return modal(`admin:modal:cm-channel:${id}`, `Canal: ${row?.name ?? id}`, [
    input("canal", "ID do canal do Discord", { value: row?.target_channel_id, max: 30 }),
  ]);
}

// ---------------------------- components ----------------------------

export async function handleMessageManagerComponent(
  interaction: MMInteraction,
  db: DB,
): Promise<void> {
  const parts = interaction.customId.split(":");
  const action = parts[2];
  const arg = parts[3];

  if (action === "list") {
    await respond(interaction, messageManagerListView(db));
    return;
  }
  if (action === "view") {
    const id = interaction.isStringSelectMenu() ? Number(interaction.values[0]) : Number(arg);
    await respond(interaction, messageManagerDetailView(db, id));
    return;
  }
  if (action === "new") {
    await interaction.showModal(newModal());
    return;
  }
  if (action === "edit") {
    const kind = parts[3];
    const id = Number(parts[4]);
    const modals: Record<string, () => ModalBuilder> = {
      content: () => contentModal(db, id),
      images: () => imagesModal(db, id),
      footer: () => footerModal(db, id),
      buttons: () => buttonsModal(db, id),
      channel: () => channelModal(db, id),
    };
    const build = modals[kind];
    if (build) await interaction.showModal(build());
    return;
  }
  if (action === "publish" && arg) {
    const id = Number(arg);
    await interaction.deferUpdate();
    const result = await publishCustomMessage(interaction.client, db, id);
    const notice = result.ok
      ? result.action === "edited"
        ? "✅ Mensagem existente atualizada no Discord (sem duplicar)."
        : "✅ Mensagem publicada no Discord."
      : `❌ Falha ao publicar: ${result.error}`;
    await interaction.editReply(messageManagerDetailView(db, id, notice) as never);
    return;
  }
  if (action === "unpublish" && arg) {
    const id = Number(arg);
    await interaction.deferUpdate();
    const result = await unpublishCustomMessage(interaction.client, db, id);
    const notice = result.ok
      ? result.deleted
        ? "📥 Mensagem publicada removida do Discord."
        : "📥 Não havia mensagem publicada para remover."
      : `❌ ${result.error}`;
    await interaction.editReply(messageManagerDetailView(db, id, notice) as never);
    return;
  }
  if (action === "toggle" && arg) {
    const id = Number(arg);
    const row = getCustomMessage(db, id);
    if (row) updateCustomMessage(db, id, { autoSync: !row.auto_sync });
    await respond(interaction, messageManagerDetailView(db, id));
    return;
  }
  if (action === "delete" && arg) {
    await respond(interaction, deleteConfirmView(db, Number(arg)));
    return;
  }
  if (action === "deletec" && arg) {
    const id = Number(arg);
    await interaction.deferUpdate();
    await deleteCustomMessageEverywhere(interaction.client, db, id);
    await interaction.editReply(messageManagerListView(db, "🗑️ Mensagem excluída.") as never);
    return;
  }
}

// ---------------------------- modal submits ----------------------------

export async function handleMessageManagerModal(
  interaction: ModalSubmitInteraction,
  db: DB,
): Promise<void> {
  const parts = interaction.customId.split(":");
  const action = parts[2];
  const id = parts[3] ? Number(parts[3]) : null;

  if (action === "cm-new") {
    const name = interaction.fields.getTextInputValue("nome").trim();
    const channel = interaction.fields.getTextInputValue("canal").trim();
    if (channel && !/^\d{5,25}$/.test(channel)) {
      await interaction.reply({
        embeds: [embed("❌ ID inválido", "O ID do canal deve conter apenas números.")],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    try {
      const row = createCustomMessage(db, {
        name,
        title: interaction.fields.getTextInputValue("titulo"),
        description: interaction.fields.getTextInputValue("descricao"),
        color: interaction.fields.getTextInputValue("cor"),
        targetChannelId: channel || null,
      });
      addAdminLog(db, interaction.user.id, "custom_message_created", `id=${row.id} name=${row.name}`);
      await interaction.reply({
        ...messageManagerDetailView(db, row.id, "✅ Mensagem criada."),
        flags: MessageFlags.Ephemeral,
      } as never);
    } catch {
      await interaction.reply({
        embeds: [embed("❌ Erro", "Já existe uma mensagem com esse nome.")],
        flags: MessageFlags.Ephemeral,
      });
    }
    return;
  }

  if (!id) return;

  if (action === "cm-content") {
    const result = await updateCustomMessageAndSync(interaction.client, db, id, {
      title: interaction.fields.getTextInputValue("titulo") || null,
      description: interaction.fields.getTextInputValue("descricao"),
      color: interaction.fields.getTextInputValue("cor") || null,
    });
    await replyWithResult(interaction, db, id, result.publish);
    return;
  }
  if (action === "cm-images") {
    const result = await updateCustomMessageAndSync(interaction.client, db, id, {
      imageUrl: interaction.fields.getTextInputValue("imagem") || null,
      thumbnailUrl: interaction.fields.getTextInputValue("miniatura") || null,
    });
    await replyWithResult(interaction, db, id, result.publish);
    return;
  }
  if (action === "cm-footer") {
    const result = await updateCustomMessageAndSync(interaction.client, db, id, {
      footer: interaction.fields.getTextInputValue("rodape") || null,
    });
    await replyWithResult(interaction, db, id, result.publish);
    return;
  }
  if (action === "cm-buttons") {
    const parsed = parseButtonsInput(interaction.fields.getTextInputValue("botoes"));
    const result = await updateCustomMessageAndSync(interaction.client, db, id, {
      buttonsJson: serializeButtons(parsed.buttons),
    });
    const extra = parsed.invalid.length
      ? `⚠️ ${parsed.invalid.length} linha(s) inválida(s) ignorada(s).`
      : undefined;
    await replyWithResult(interaction, db, id, result.publish, extra);
    return;
  }
  if (action === "cm-channel") {
    const channel = interaction.fields.getTextInputValue("canal").trim();
    if (channel && !/^\d{5,25}$/.test(channel)) {
      await interaction.reply({
        embeds: [embed("❌ ID inválido", "O ID do canal deve conter apenas números.")],
        flags: MessageFlags.Ephemeral,
      });
      return;
    }
    const result = await updateCustomMessageAndSync(interaction.client, db, id, {
      targetChannelId: channel || null,
    });
    await replyWithResult(interaction, db, id, result.publish);
    return;
  }
}

async function replyWithResult(
  interaction: ModalSubmitInteraction,
  db: DB,
  id: number,
  publish?: { ok: boolean; action?: string; error?: string },
  extra?: string,
): Promise<void> {
  const notices: string[] = [];
  if (extra) notices.push(extra);
  if (publish) {
    if (publish.ok) notices.push(publish.action === "edited" ? "✅ Atualizado no Discord (modo automático)." : "✅ Publicado no Discord.");
    else notices.push(`⚠️ Salvo, mas falhou ao atualizar no Discord: ${publish.error}`);
  } else {
    notices.push("💾 Alterações salvas.");
  }
  await interaction.reply({
    ...messageManagerDetailView(db, id, notices.join("\n")),
    flags: MessageFlags.Ephemeral,
  } as never);
}
