# 🛍️ Discord Panel Store

Bot profissional de vendas automáticas para Discord: loja interativa, pagamento Pix pelo Mercado Pago, entrega automática de keys na DM, cargos por comprador e painel administrativo completo dentro do próprio Discord.

> Feito com Node.js + TypeScript + discord.js + SQLite + Express + API oficial do Mercado Pago.

---

## Funcionalidades

- **Loja interativa** com categorias, produtos, durações, preços e estoque em tempo real (embeds, botões e menus).
- **Pagamento Pix** via API oficial do Mercado Pago (QR Code + copia e cola).
- **Confirmação real de pagamento**: webhook com verificação de assinatura + consulta direta à API. Nunca confia em comprovante ou clique do cliente.
- **Entrega automática de keys** por DM, com reserva atômica de estoque e proteção contra entrega duplicada (inclusive após reinício).
- **Cargos automáticos** por produto/duração, com validade opcional.
- **Painel administrativo** completo no Discord (`/painel-admin`): produtos, durações, estoque, vendas, cargos, mensagens, configurações e estatísticas.
- **Mensagens 100% personalizáveis** (título, descrição, cor, imagem, miniatura, rodapé, textos de botões) com variáveis `{cliente}`, `{produto}`, `{duracao}`, `{preco}`, `{key}`, `{pedido}`, `{data}` e mais.
- **Gerenciador de Mensagens por canal**: crie mensagens próprias (Entrada, Informações, Termos, Pagamentos, Suporte, Regras), edite conteúdo, imagens, rodapé e botões/links, publique em qualquer canal e atualize no lugar sem duplicar.
- **Carrinhos privados de compra**: cada cliente compra em um canal exclusivo, com Pix e entrega dentro dele; a mensagem da loja permanece intacta como catálogo.
- **Logs automáticos** em canal configurado (sem expor keys).
- **Estatísticas** de faturamento, pedidos, keys e produtos mais vendidos, filtráveis por período.
- **Recuperação após reinício**: jobs reconciliam pagamentos pendentes, entregas e cargos.
- **Presença 24/7 em canal de voz**: entra automaticamente, fica conectado mesmo vazio, reconecta se cair e sobrevive a reinícios (configurável).
- **Segurança**: sem credenciais no código, controle de permissões, validação de valores, idempotência no banco.

---

## Arquitetura

```
src/
├─ index.ts                 # entrada: sobe bot + servidor web + jobs
├─ config.ts                # leitura/validacao de variaveis de ambiente
├─ logger.ts
├─ types.ts
├─ db/
│  ├─ index.ts              # conexao SQLite (node:sqlite), transacoes
│  ├─ migrations.ts         # schema + seeds (settings/templates)
│  └─ repositories/         # produtos, keys, pedidos, settings, templates, roles, logs, stats
├─ services/
│  ├─ mercadopago.ts        # cliente da API oficial + verificacao de assinatura
│  ├─ order-service.ts      # checkout (pedido + cobranca Pix)
│  ├─ payment-service.ts    # confirmacao idempotente de pagamento
│  ├─ delivery-service.ts   # reserva/entrega da key + recuperacao
│  ├─ role-service.ts       # cargos e expiracao
│  ├─ template-service.ts   # renderizacao das mensagens
│  ├─ log-service.ts        # logs em canal
│  └─ errors.ts
├─ discord/
│  ├─ client.ts             # cliente discord.js
│  ├─ commands.ts           # definicao dos comandos
│  ├─ deploy-commands.ts    # registro dos comandos
│  ├─ interactions/
│  │  ├─ router.ts          # roteia comandos/botoes/selects/modais
│  │  ├─ store.ts           # fluxo da loja
│  │  └─ admin.ts           # painel administrativo
│  └─ ui/embeds.ts
├─ web/
│  ├─ server.ts             # Express (/health, /webhook/mercadopago)
│  └─ webhook.ts            # processamento do webhook
└─ jobs/scheduler.ts        # reconciliacao periodica
tests/                      # Vitest (21 testes de regras criticas)
```

**Banco:** SQLite via módulo nativo `node:sqlite` (sem dependência nativa). Transações `BEGIN IMMEDIATE` serializam reservas de estoque; constraints `UNIQUE` no banco impedem key entregue duas vezes.

---

## Requisitos

- Node.js **24+** (recomendado 26 LTS)
- Um servidor Discord onde você seja administrador
- Conta no Mercado Pago
- (Produção) conta no Render ou hospedagem com execução contínua

---

## 1. Criando o bot no Discord

1. Acesse <https://discord.com/developers/applications> → **New Application**.
2. Em **Bot** → **Reset Token** e guarde o token (`DISCORD_TOKEN`).
3. Em **General Information**, copie o **Application ID** (`DISCORD_CLIENT_ID`).
4. Ainda em **Bot**, não é necessario habilitar intents privilegiadas (usamos apenas `Guilds`).
5. Convide o bot com as permissões:
   - `bot` e `applications.commands` (escopos)
   - Ver Canais, Enviar Mensagens, Inserir Links, Anexar Arquivos, Ler Histórico
   - **Gerenciar Cargos** (para entregar os cargos comprados)
   - O cargo do bot precisa estar **acima** dos cargos que ele entrega.

URL de convite (troque `SEU_CLIENT_ID`):
```
https://discord.com/oauth2/authorize?client_id=SEU_CLIENT_ID&scope=bot%20applications.commands&permissions=268520448
```

> Para descobrir seu ID de usuario: Discord → Configurações → Avançado → Modo desenvolvedor → clique com o botão direito no seu nome → Copiar ID.

---

## 2. Mercado Pago

1. Acesse <https://www.mercadopago.com.br/developers/panel> e crie/abra uma aplicação.
2. Em **Credenciais**, copie o **Access Token** (`MERCADOPAGO_ACCESS_TOKEN`).
   - Para testes, use as credenciais de **teste** e um usuário de teste do MP.
3. Em **Webhooks** da aplicação:
   - URL: `https://SEU_DOMINIO/webhook/mercadopago`
   - Eventos: **Pagamentos**
   - Copie a **assinatura secreta** (`MERCADOPAGO_WEBHOOK_SECRET`).

O bot valida a assinatura `x-signature` (HMAC-SHA256) e **sempre** consulta o pagamento na API antes de confirmar. Notificações falsas não conseguem aprovar pedidos.

> O Pix exige `PUBLIC_BASE_URL` público (o Mercado Pago precisa alcançar o webhook). Em desenvolvimento, use um túnel (ngrok/cloudflared).
>
> Em testes locais sem webhook público, basta deixar `PUBLIC_BASE_URL` vazio: a cobrança Pix é criada normalmente e o status é confirmado consultando a API (botão **Verificar pagamento** ou o job de reconciliação a cada 2 minutos).

---

## 3. Configuração

Copie `.env.example` para `.env` e preencha:

| Variável | Obrigatória | Descrição |
|---|---|---|
| `DISCORD_TOKEN` | sim | Token do bot |
| `DISCORD_CLIENT_ID` | sim | Application ID |
| `DISCORD_GUILD_ID` | não | Registra comandos só neste servidor (instantâneo). Vazio = global |
| `MERCADOPAGO_ACCESS_TOKEN` | para vendas | Access Token do Mercado Pago |
| `MERCADOPAGO_WEBHOOK_SECRET` | recomendada | Assinatura secreta do webhook |
| `MERCADOPAGO_SANDBOX` | não | `true` para credenciais de teste |
| `PUBLIC_BASE_URL` | para vendas | URL pública do app (ex: `https://minha-loja.onrender.com`) |
| `PORT` | não | Porta HTTP (Render define automaticamente) |
| `DATABASE_PATH` | não | Arquivo SQLite (padrão `./data/store.db`) |
| `OWNER_IDS` | recomendada | IDs de administradores separados por vírgula |
| `LOG_LEVEL` | não | `debug` \| `info` \| `warn` \| `error` |

---

## 4. Instalação local

```bash
npm install
npm run build
npm run deploy:commands     # registra os comandos no Discord
npm run dev                 # inicia em modo desenvolvimento
# ou: npm start             # inicia o build compilado
```

As migrações do banco rodam automaticamente na inicialização.

**Testes:**
```bash
npm test
```

---

## 5. Deploy no Render

1. Suba o projeto para um repositório no GitHub (o `.gitignore` já protege `.env`, `node_modules`, `dist` e o banco).
2. No Render: **New → Web Service** → conecte o repositório.
3. Configuração:
   - **Build Command:** `npm ci && npm run build`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
   - Plano **Starter ou superior** (o plano free suspende por inatividade e derruba o bot).
4. **Disco persistente** (obrigatório para não perder o banco em cada deploy):
   - Mount path: `/var/data`
   - Variável `DATABASE_PATH=/var/data/store.db`
5. Em **Environment**, cadastre as variáveis do `.env`. Em `PUBLIC_BASE_URL`, use a URL do serviço (`https://seu-app.onrender.com`).
6. Deploy. Depois rode o registro dos comandos uma vez (localmente, com o mesmo `.env`): `npm run deploy:commands`.
7. Configure o webhook no Mercado Pago apontando para `https://seu-app.onrender.com/webhook/mercadopago`.

> O `render.yaml` incluído já descreve o serviço, o disco e as variáveis.

---

## 6. Primeiros passos dentro do Discord

1. No servidor, rode `/configurar-loja` definindo canal da loja, canal de logs e cargo admin (ou use `OWNER_IDS`).
2. `/adicionar-produto` → cadastre um produto.
3. No produto, adicione durações: pelo painel `/painel-admin` → Produtos → produto → **➕ Duração** (nome, dias, preço, cargo).
4. `/adicionar-keys` (ou painel → Estoque) para cadastrar as keys de cada duração.
5. `/painel-admin` → Configurações → **📢 Publicar loja** para postar o painel no canal da loja.
6. Teste uma compra com credenciais de sandbox do Mercado Pago.

---

## 7. Comandos

| Comando | Quem usa | Descrição |
|---|---|---|
| `/loja` | cliente | Abre a loja |
| `/meus-pedidos` | cliente | Pedidos recentes e reenvio de key |
| `/painel-admin` | admin | Painel completo |
| `/configurar-loja` | admin | Canais, cargo admin e nome |
| `/adicionar-produto` | admin | Cadastra produto |
| `/editar-produto` | admin | Edita produto |
| `/remover-produto` | admin | Remove produto (com confirmação) |
| `/adicionar-keys` | admin | Adiciona keys em massa a uma variação |
| `/adicionar-estoque` | admin | Formulário de keys em massa |
| `/consultar-estoque` | admin | Estoque por variação |
| `/editar-preco` | admin | Altera preço |
| `/configurar-cargo` | admin | Cargo e validade por variação |
| `/configurar-mensagem` | admin | Edita mensagens |
| `/consultar-vendas` | admin | Estatísticas por período |
| `/consultar-pedido` | admin | Detalhes de um pedido |
| `/reenviar-key` | admin | Reenvia key ao comprador |
| `/pausar-vendas` | admin | Pausa/reativa vendas |

Administradores: IDs em `OWNER_IDS`, cargo configurado ou quem tem “Gerenciar Servidor”.

### Gerenciador de Mensagens

Disponível em `/painel-admin` → **📨 Gerenciador de Mensagens**:

- Crie mensagens próprias e escolha o canal de destino de cada uma.
- Edite título, descrição, cor, imagem, miniatura, rodapé e botões.
- Modelos iniciais já criados: **Entrada, Informações, Termos e condições, Pagamentos, Suporte e Regras**.
- **📤 Publicar / Atualizar**: se a mensagem já foi publicada, ela é editada no Discord em vez de gerar outra cópia.
- **📥 Despublicar** e **🗑️ Excluir** removem apenas a mensagem que o próprio bot publicou (nunca outras).
- **🔁 Auto ON/OFF**: ligado, cada edição salva atualiza automaticamente a mensagem publicada; desligado, a atualização é manual pelo botão Atualizar.
- Tudo é salvo no banco SQLite e persiste após reiniciar o bot.

Formato dos botões (um por linha): `Rótulo | https://link | emoji` ou `Rótulo | loja | emoji` (o segundo abre a loja).

### Carrinhos privados de compra

Ao clicar em **Comprar**, o bot cria (ou reutiliza) um canal privado do cliente dentro da categoria configurada:

- Somente o cliente, o bot e a equipe autorizada enxergam o canal (`@everyone` recebe negação de Ver Canal).
- QR Code Pix, código copia e cola, status do pagamento, botões de verificar/cancelar/reenviar key acontecem dentro do carrinho.
- A mensagem principal do `/loja` é um catálogo permanente e nunca é editada pelas etapas de compra.
- Após pagamento+entrega ou cancelamento/expiração, o carrinho é encerrado e excluído automaticamente após 10 segundos (tempo configurável no painel, sem apagar o pedido do banco).
- Configuração: `/painel-admin` → **🛒 Gerenciamento de Carrinhos** (categoria, ativar/desativar, exclusão automática, tempo, cargos com acesso, carrinhos ativos, histórico, encerramento manual).

### Sistema de Tickets

Em `/painel-admin` → **🎫 Sistema de Tickets**:

- Ativar/desativar, canal do painel, categoria dos tickets, cargos de suporte, canal de logs, limite de tickets por usuário, tempo de exclusão após encerrar, mensagens de abertura/encerramento e configurações do Booster.
- **📢 Publicar painel**: envia (ou atualiza no lugar) o painel de suporte com os botões das categorias: Suporte técnico, Compras, Keys, Seja Booster e Outros.
- Cada ticket é um canal privado (`ticket-0001`) visível apenas para o cliente, equipe autorizada e o bot, com botões **Assumir**, **Adicionar/Remover membro**, **Notificar** e **Fechar** (com motivo, transcript salvo no canal de logs e exclusão automática do canal após o tempo configurado).
- **Benefício Booster**: valida o cargo de Booster, impede resgate duplicado e entrega uma key **real** do estoque da variação configurada (nenhuma key fictícia é gerada).
- Permissões do bot: **Gerenciar Canais**, **Gerenciar Mensagens**, **Ver Canais**, **Enviar Mensagens**, **Inserir Links**, **Anexar Arquivos** e **Ler Histórico**.

### Proteção de contas

Em `/painel-admin` → **🛡️ Proteção de Contas` (chega **desativado** por segurança):

- Qualquer membro **sem cargo protegido** que enviar UMA mensagem no canal de proteção é **banido permanentemente** e tem as mensagens limpas (texto, threads acessíveis), com aviso único no canal e log detalhado.
- São ignorados automaticamente: administradores, dono do servidor, bots, webhooks e o próprio bot.
- Configuração: canal de proteção, canal de logs, cargos protegidos, ativar/desativar.
- Histórico, usuários banidos, resultados de limpeza e falhas ficam disponíveis no painel.
- Permissões necessárias ao bot: **Banir Membros, Gerenciar Mensagens, Ver Canais, Ler Histórico, Enviar Mensagens, Inserir Links**.
- **Castigo por link**: membros sem cargo protegido que enviarem link em qualquer chat recebem timeout (padrão 60 minutos, configurável). Requer o **Message Content Intent** habilitado no Developer Portal e `ENABLE_MESSAGE_CONTENT=true` no `.env`, além da permissão **Moderar Membros**.

### Sistema de Verificação

Disponível em `/painel-admin` → **🛡️ Sistema de Verificação** (requer a permissão de admin do painel):

- **Entrada de membros**: ao entrar, o membro recebe o cargo de visitante e uma mensagem de boas-vindas é enviada no canal de verificação.
- **Painel de verificação**: botão "✅ Verificar minha conta" → desafio CAPTCHA (código de 6 caracteres) → ao acertar, remove o cargo de visitante e entrega o cargo de verificado.
- **Proteção contra spam**: limite de tentativas erradas por janela de tempo (configurável).
- **Administração**: configurar canal, cargos, título, descrição, cor, imagem, texto do botão, boas-vindas, mensagem de sucesso e limites; ativar/desativar; publicar/atualizar a mensagem (sem duplicar); ver estatísticas.
- **Logs**: entradas, verificações e falhas são registradas no canal de logs.

Para detectar entradas de membros, o bot precisa do **Server Members Intent** habilitado no Discord Developer Portal e de `ENABLE_MEMBER_EVENTS=true` no `.env`. Canais restritos devem liberar acesso apenas ao cargo de verificado (e negar para `@everyone`/visitante).

### Canal de voz 24/7
O bot pode permanecer conectado a um canal de voz mesmo vazio, reentrando automaticamente se cair, for movido ou desconectado, e reentrando após reinícios do bot.

- Configure por `/configurar-loja` → opção `canal-voz`, ou pelo `/painel-admin` → **Configurações** → **🔊 Canal de voz** (deixe vazio para desativar).
- O bot precisa da permissão **Conectar** no canal de voz escolhido.
- O ID fica salvo no banco (`settings.voice_channel_id`), então persiste entre deploys.
- Teste manual de conexão: `npx tsx scripts/voice-live-test.ts <ID_DO_CANAL>`.

---

## 8. Como a compra funciona

1. Cliente navega na loja (`/loja` ou painel publicado).
2. Escolhe produto → duração → **Comprar** (sem formulário: o e-mail técnico exigido pela API do Mercado Pago é gerado automaticamente).
3. O bot cria o pedido (`PED-XXXXXXXX`) e a cobrança Pix; mostra QR Code e copia e cola, com **prazo de expiração configurável** (padrão 10 minutos, ajustável no painel ou via `/configurar-loja expiracao-min`).
4. O cliente paga. O Mercado Pago chama o webhook; o bot verifica a assinatura e consulta a API.
5. Somente com status aprovado e **valor igual ao do pedido**, numa única transação: pedido vira pago, key é reservada e a entrega é registrada.
6. O bot envia a key na DM e adiciona o cargo. Se a DM falhar, o pedido fica “falha na entrega” e o cliente pode clicar em **📩 Receber Key** (ou usar `/meus-pedidos`).
7. Notificações repetidas são ignoradas (idempotência por `mp_payment_id` e status do pedido).

---

## 9. Banco de dados

Tabelas: `products`, `variants`, `keys`, `users`, `orders`, `payments`, `deliveries`, `role_assignments`, `settings`, `message_templates`, `admin_logs`, `schema_migrations`.

**Backup:** copie o arquivo `DATABASE_PATH` (no Render, algo em `/var/data`). Com WAL ativo, prefira parar o app ou usar `sqlite3 store.db ".backup backup.db"`.

---

## 10. Segurança

- Nenhuma credencial no código; tudo via `.env` (ignorado pelo Git).
- Webhook: assinatura HMAC validada + consulta à API oficial.
- Pedido só é pago uma vez; key tem `UNIQUE` e a entrega é transacional.
- Keys nunca aparecem em logs públicos (apenas mascaradas na DM/log interno de entrega).
- Comandos administrativos checam permissão em tempo de execução.
- Ações administrativas são registradas em `admin_logs` e no canal de logs.

---

## 11. Solução de problemas

- **“Variaveis de ambiente obrigatorias ausentes”** → preencha o `.env`.
- **Comandos não aparecem** → rode `npm run deploy:commands`; global pode levar minutos. Use `DISCORD_GUILD_ID` para registro instantâneo.
- **DM não chega** → o cliente precisa permitir DMs do servidor; use `/meus-pedidos` para reenviar.
- **Cargo não é adicionado** → verifique permissão “Gerenciar Cargos” e se o cargo do bot está acima do cargo entregue.
- **Webhook não confirma** → confira `PUBLIC_BASE_URL`, se a URL `/webhook/mercadopago` está acessível e se o token/segredo do MP estão corretos.
- **Pagamento aprovado mas sem key** → estoque zerado no momento do pagamento: o bot avisa no log e entrega automaticamente assim que você adicionar keys.
