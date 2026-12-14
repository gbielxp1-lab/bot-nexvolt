import { ChannelType, SlashCommandBuilder, type RESTPostAPIChatInputApplicationCommandsJSONBody, type SlashCommandOptionsOnlyBuilder } from "discord.js";

export const TEMPLATE_KEYS = [
  "store_home",
  "store_category",
  "store_product",
  "store_variant",
  "pix_payment",
  "payment_pending",
  "payment_approved",
  "payment_rejected",
  "delivery_success",
  "delivery_dm_failed",
  "out_of_stock",
  "welcome",
  "order_cancelled",
  "generic_error",
] as const;

export function buildCommands(): RESTPostAPIChatInputApplicationCommandsJSONBody[] {
  // O controle de acesso e feito em runtime (OWNER_IDS, cargo admin ou
  // Gerenciar Servidor), e nao pelo default_member_permissions do Discord,
  // para que donos sem a permissao "Gerenciar Servidor" tambem vejam os comandos.
  const admin = (b: SlashCommandBuilder | SlashCommandOptionsOnlyBuilder) => b;
  return [
    new SlashCommandBuilder()
      .setName("loja")
      .setDescription("Abre a loja de paineis")
      .toJSON(),
    new SlashCommandBuilder()
      .setName("meus-pedidos")
      .setDescription("Ve seus pedidos recentes e reenvia a key se a DM falhou")
      .toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("painel-admin")
        .setDescription("Abre o painel administrativo completo da loja"),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("configurar-loja")
        .setDescription("Configura canais da loja e cargo de administrador")
        .addChannelOption((o) =>
          o.setName("canal-loja").setDescription("Canal onde a loja sera divulgada").setRequired(false),
        )
        .addChannelOption((o) =>
          o.setName("canal-logs").setDescription("Canal que recebera os logs do bot").setRequired(false),
        )
        .addRoleOption((o) =>
          o.setName("cargo-admin").setDescription("Cargo com acesso ao painel administrativo").setRequired(false),
        )
        .addChannelOption((o) =>
          o
            .setName("canal-voz")
            .setDescription("Canal de voz onde o bot ficara conectado 24/7")
            .setRequired(false)
            .addChannelTypes(ChannelType.GuildVoice),
        )
        .addStringOption((o) =>
          o.setName("nome-loja").setDescription("Nome exibido nas mensagens da loja").setRequired(false),
        )
        .addIntegerOption((o) =>
          o
            .setName("expiracao-min")
            .setDescription("Validade do Pix em minutos (padrao 3)")
            .setRequired(false)
            .setMinValue(1)
            .setMaxValue(1440),
        ),
    ).toJSON(),
    admin(new SlashCommandBuilder().setName("adicionar-produto").setDescription("Cadastra um novo produto")).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("remover-produto")
        .setDescription("Remove um produto (e suas variacoes/keys)")
        .addIntegerOption((o) =>
          o.setName("id").setDescription("ID do produto").setRequired(true).setMinValue(1),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("editar-produto")
        .setDescription("Edita nome, descricao, categoria ou imagem de um produto")
        .addIntegerOption((o) =>
          o.setName("id").setDescription("ID do produto").setRequired(true).setMinValue(1),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("adicionar-keys")
        .setDescription("Adiciona keys ao estoque de uma variacao")
        .addIntegerOption((o) =>
          o.setName("variacao").setDescription("ID da variacao (use /consultar-estoque)").setRequired(true).setMinValue(1),
        )
        .addStringOption((o) =>
          o.setName("keys").setDescription("Keys separadas por linha, virgula ou ponto e virgula").setRequired(true),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("consultar-estoque")
        .setDescription("Mostra o estoque de todas as variacoes"),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("editar-preco")
        .setDescription("Altera o preco de uma variacao")
        .addIntegerOption((o) =>
          o.setName("variacao").setDescription("ID da variacao").setRequired(true).setMinValue(1),
        )
        .addNumberOption((o) =>
          o.setName("preco").setDescription("Novo preco em reais (ex: 29.90)").setRequired(true).setMinValue(0),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("configurar-cargo")
        .setDescription("Configura o cargo entregue ao comprador de uma variacao")
        .addIntegerOption((o) =>
          o.setName("variacao").setDescription("ID da variacao").setRequired(true).setMinValue(1),
        )
        .addRoleOption((o) =>
          o.setName("cargo").setDescription("Cargo a entregar (deixe vazio para remover)").setRequired(false),
        )
        .addIntegerOption((o) =>
          o.setName("validade-dias").setDescription("Dias ate o cargo expirar (vazio = sem expiracao)").setRequired(false).setMinValue(1),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("configurar-mensagem")
        .setDescription("Edita os textos/embeds das mensagens do bot")
        .addStringOption((o) =>
          o
            .setName("tipo")
            .setDescription("Qual mensagem editar")
            .setRequired(true)
            .addChoices(...TEMPLATE_KEYS.map((k) => ({ name: k, value: k }))),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("consultar-vendas")
        .setDescription("Estatisticas e historico de vendas")
        .addStringOption((o) =>
          o
            .setName("periodo")
            .setDescription("Periodo do relatorio")
            .setRequired(false)
            .addChoices(
              { name: "Hoje", value: "hoje" },
              { name: "Ultimos 7 dias", value: "7d" },
              { name: "Ultimos 30 dias", value: "30d" },
              { name: "Total", value: "total" },
            ),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("consultar-pedido")
        .setDescription("Consulta um pedido pelo ID publico (PED-XXXXXXXX)")
        .addStringOption((o) =>
          o.setName("pedido").setDescription("ID publico do pedido").setRequired(true),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("reenviar-key")
        .setDescription("Reenvia a key de um pedido para o comprador")
        .addStringOption((o) =>
          o.setName("pedido").setDescription("ID publico do pedido").setRequired(true),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("adicionar-estoque")
        .setDescription("Abre o formulario de adicao de keys em massa")
        .addIntegerOption((o) =>
          o.setName("variacao").setDescription("ID da variacao").setRequired(true).setMinValue(1),
        ),
    ).toJSON(),
    admin(
      new SlashCommandBuilder()
        .setName("pausar-vendas")
        .setDescription("Pausa ou reativa as vendas da loja")
        .addBooleanOption((o) =>
          o.setName("pausar").setDescription("true pausa, false reativa").setRequired(true),
        ),
    ).toJSON(),
  ];
}
