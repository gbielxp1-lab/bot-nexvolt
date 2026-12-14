import { nowIso } from "../utils/time";
import { type DB, run, transaction } from "./index";

interface Migration {
  version: number;
  name: string;
  sql: string;
}

const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: "schema inicial",
    sql: `
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'Geral',
  image_url TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE variants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  duration_label TEXT NOT NULL,
  duration_days INTEGER CHECK (duration_days IS NULL OR duration_days > 0),
  price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
  role_id TEXT,
  role_expires_days INTEGER CHECK (role_expires_days IS NULL OR role_expires_days > 0),
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (product_id, duration_label)
);

CREATE TABLE users (
  discord_id TEXT PRIMARY KEY,
  username TEXT,
  first_seen TEXT NOT NULL,
  last_seen TEXT NOT NULL
);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  variant_id INTEGER NOT NULL REFERENCES variants(id),
  quantity INTEGER NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price_cents INTEGER NOT NULL,
  total_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','delivered','delivery_failed','cancelled','refunded')),
  payer_email TEXT,
  mp_payment_id TEXT,
  pix_code TEXT,
  pix_qr_base64 TEXT,
  guild_id TEXT,
  channel_id TEXT,
  message_id TEXT,
  created_at TEXT NOT NULL,
  paid_at TEXT,
  delivered_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX idx_orders_mp_payment ON orders(mp_payment_id) WHERE mp_payment_id IS NOT NULL;
CREATE INDEX idx_orders_user ON orders(user_id);
CREATE INDEX idx_orders_status ON orders(status);

CREATE TABLE payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  mp_payment_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  status_detail TEXT,
  amount_cents INTEGER NOT NULL,
  raw_payload TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  variant_id INTEGER NOT NULL REFERENCES variants(id) ON DELETE CASCADE,
  key_value TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','reserved','delivered')),
  order_id INTEGER REFERENCES orders(id),
  added_by TEXT,
  reserved_at TEXT,
  delivered_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_keys_variant_status ON keys(variant_id, status);

CREATE TABLE deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
  key_id INTEGER NOT NULL UNIQUE REFERENCES keys(id),
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','sent','failed')),
  dm_message_id TEXT,
  last_error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE role_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL UNIQUE REFERENCES orders(id),
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role_id TEXT NOT NULL,
  expires_at TEXT,
  removed INTEGER NOT NULL DEFAULT 0 CHECK (removed IN (0,1)),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_role_assignments_expiry ON role_assignments(removed, expires_at);

CREATE TABLE admin_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT NOT NULL,
  action TEXT NOT NULL,
  details TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE message_templates (
  key TEXT PRIMARY KEY,
  title TEXT,
  description TEXT NOT NULL,
  color TEXT,
  image_url TEXT,
  thumbnail_url TEXT,
  footer TEXT,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    version: 2,
    name: "loja sem categorias: texto inicial atualizado",
    sql: `
UPDATE message_templates
SET description = 'Bem-vindo(a), {cliente}!

Confira nossos produtos abaixo e selecione no menu para ver durações e preços.

✨ Entrega automática de keys
🔒 Pagamento seguro via Pix (Mercado Pago)'
WHERE key = 'store_home'
  AND description = 'Bem-vindo(a), {cliente}!

Escolha uma **categoria** no menu abaixo para navegar pelos produtos.

✨ Entrega automática de keys
🔒 Pagamento seguro via Pix (Mercado Pago)';
`,
  },
  {
    version: 3,
    name: "mensagens personalizadas por canal",
    sql: `
CREATE TABLE custom_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  title TEXT,
  description TEXT NOT NULL DEFAULT '',
  color TEXT,
  image_url TEXT,
  thumbnail_url TEXT,
  footer TEXT,
  buttons_json TEXT NOT NULL DEFAULT '[]',
  target_channel_id TEXT,
  published_channel_id TEXT,
  message_id TEXT,
  auto_sync INTEGER NOT NULL DEFAULT 0 CHECK (auto_sync IN (0,1)),
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`,
  },
  {
    version: 4,
    name: "expiracao do pagamento Pix",
    sql: `
ALTER TABLE orders ADD COLUMN expires_at TEXT;
`,
  },
  {
    version: 5,
    name: "sistema de verificacao de membros",
    sql: `
CREATE TABLE verifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('success','failed','blocked')),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_verifications_user ON verifications(guild_id, user_id, created_at);
`,
  },
  {
    version: 6,
    name: "carrinhos privados de compra",
    sql: `
CREATE TABLE carts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  order_id INTEGER REFERENCES orders(id),
  checkout_message_id TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled','closed')),
  created_at TEXT NOT NULL,
  closed_at TEXT,
  delete_at TEXT,
  deleted_at TEXT
);
CREATE INDEX idx_carts_user ON carts(guild_id, user_id, status);
CREATE INDEX idx_carts_delete ON carts(status, delete_at);
`,
  },
  {
    version: 7,
    name: "boas-vindas por membro para exclusao apos verificacao",
    sql: `
CREATE TABLE welcome_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX idx_welcome_user ON welcome_messages(guild_id, user_id, deleted_at);
`,
  },
  {
    version: 8,
    name: "protecao contra contas comprometidas",
    sql: `
CREATE TABLE protection_incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  user_tag TEXT,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  reason TEXT NOT NULL,
  ban_status TEXT NOT NULL DEFAULT 'pending' CHECK (ban_status IN ('pending','banned','failed')),
  ban_error TEXT,
  messages_found INTEGER NOT NULL DEFAULT 0,
  messages_deleted INTEGER NOT NULL DEFAULT 0,
  messages_failed INTEGER NOT NULL DEFAULT 0,
  channels_failed TEXT NOT NULL DEFAULT '[]',
  cleanup_status TEXT NOT NULL DEFAULT 'pending' CHECK (cleanup_status IN ('pending','running','completed','partial','failed')),
  notice_message_id TEXT,
  created_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE INDEX idx_protection_user ON protection_incidents(guild_id, user_id, created_at);
`,
  },
  {
    version: 9,
    name: "aviso de protecao enviado por DM",
    sql: `
ALTER TABLE protection_incidents ADD COLUMN notice_channel_id TEXT;
`,
  },
  {
    version: 10,
    name: "castigo por envio de links",
    sql: `
CREATE TABLE link_guard_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  message_id TEXT NOT NULL UNIQUE,
  timeout_minutes INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('applied','failed')),
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_link_guard_user ON link_guard_actions(guild_id, user_id, created_at);
`,
  },
  {
    version: 11,
    name: "sistema de tickets",
    sql: `
CREATE TABLE tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number INTEGER NOT NULL,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','deleted')),
  claimed_by TEXT,
  claimed_at TEXT,
  control_message_id TEXT,
  transcript TEXT,
  closed_by TEXT,
  close_reason TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  delete_at TEXT,
  UNIQUE (guild_id, number)
);
CREATE INDEX idx_tickets_user ON tickets(guild_id, user_id, status);
CREATE INDEX idx_tickets_delete ON tickets(status, delete_at);

CREATE TABLE ticket_participants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL,
  UNIQUE (ticket_id, user_id)
);

CREATE TABLE ticket_staff_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  action TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE booster_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  guild_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  ticket_id INTEGER,
  status TEXT NOT NULL CHECK (status IN ('requested','approved','denied','delivered','failed')),
  variant_id INTEGER,
  key_id INTEGER,
  approved_by TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_booster_user ON booster_redemptions(guild_id, user_id, status);
`,
  },
];

export function migrate(db: DB): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const applied = new Set(
    (
      db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>
    ).map((r) => Number(r.version)),
  );
  for (const migration of MIGRATIONS) {
    if (applied.has(migration.version)) continue;
    transaction(db, () => {
      db.exec(migration.sql);
      run(
        db,
        "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
        migration.version,
        migration.name,
        nowIso(),
      );
    });
    console.log(`[db] migration ${migration.version} applied: ${migration.name}`);
  }
  seedDefaults(db);
}

const DEFAULT_SETTINGS: Record<string, string> = {
  store_name: "Minha Loja",
  currency: "BRL",
  sales_paused: "0",
  store_channel_id: "",
  log_channel_id: "",
  admin_role_id: "",
  voice_channel_id: "",
  verification_enabled: "0",
  verification_channel_id: "",
  verification_visitor_role_id: "",
  verification_verified_role_id: "",
  verification_message_id: "",
  verification_message_channel_id: "",
  verification_title: "✅ Verificação",
  verification_description:
    "Para liberar o acesso ao servidor, confirme que você é humano clicando no botão abaixo.\n\nAo se verificar você concorda em seguir as regras do servidor.",
  verification_color: "#57F287",
  verification_image_url: "",
  verification_button_text: "✅ Verificar minha conta",
  verification_success_message: "Verificação concluída! Seja bem-vindo(a) ao servidor. 🎉",
  verification_welcome_message: "👋 Bem-vindo(a), {cliente}! Clique no botão de verificação para liberar o acesso.",
  verification_captcha_max_attempts: "5",
  verification_captcha_window_minutes: "10",
  carts_enabled: "1",
  carts_category_id: "",
  carts_auto_delete: "1",
  carts_delete_seconds: "10",
  carts_admin_role_ids: "",
  protection_enabled: "0",
  protection_channel_id: "",
  protection_role_ids: "",
  protection_log_channel_id: "",
  linkguard_enabled: "0",
  linkguard_timeout_minutes: "60",
  tickets_enabled: "0",
  tickets_panel_channel_id: "",
  tickets_panel_message_id: "",
  tickets_panel_message_channel_id: "",
  tickets_category_id: "",
  tickets_staff_role_ids: "",
  tickets_log_channel_id: "",
  tickets_max_per_user: "1",
  tickets_delete_seconds: "60",
  tickets_allow_reopen: "1",
  tickets_open_message:
    "Bem-vindo(a) ao seu ticket, {cliente}!\n\nDescreva seu problema com o máximo de detalhes (prints, IDs de pedido, mensagens de erro). Nossa equipe responderá o mais breve possível.\n\n⏳ Evite mensagens repetidas.",
  tickets_close_message: "Ticket encerrado. Obrigado pelo contato! 💙",
  tickets_booster_enabled: "1",
  tickets_booster_role_id: "",
  tickets_booster_variant_id: "",
  tickets_booster_duration_days: "30",
  role_expiry_enabled: "0",
  pix_expiration_minutes: "10",
  support_url: "",
  btn_buy: "🛒 Comprar",
  btn_back: "⬅️ Voltar",
  btn_receive: "📩 Receber Key",
  btn_check_payment: "🔄 Verificar pagamento",
  btn_cancel: "✖️ Cancelar",
};

const DEFAULT_TEMPLATES: Array<{
  key: string;
  title: string;
  description: string;
  color: string;
  footer: string | null;
}> = [
  {
    key: "store_home",
    title: "🛍️ {loja}",
    description:
      "Bem-vindo(a), {cliente}!\n\nConfira nossos produtos abaixo e selecione no menu para ver durações e preços.\n\n✨ Entrega automática de keys\n🔒 Pagamento seguro via Pix (Mercado Pago)",
    color: "#5865F2",
    footer: "Selecione uma categoria para continuar",
  },
  {
    key: "store_category",
    title: "🗂️ Categoria: {categoria}",
    description:
      "Escolha um **produto** no menu abaixo para ver as durações e preços disponíveis.\n\n{cliente}, é só selecionar que eu mostro os detalhes!",
    color: "#5865F2",
    footer: "Use o menu para navegar",
  },
  {
    key: "store_product",
    title: "{produto}",
    description: "{descricao}\n\nEscolha a **duração** desejada no menu abaixo.",
    color: "#5865F2",
    footer: "Valores em {moeda}",
  },
  {
    key: "store_variant",
    title: "{produto} — {duracao}",
    description:
      "**Produto:** {produto}\n**Duração:** {duracao}\n**Preço:** {preco}\n**Estoque:** {estoque} unidade(s)\n\nClique em **Comprar** para gerar o pagamento Pix.",
    color: "#5865F2",
    footer: "Pagamento processado pelo Mercado Pago",
  },
  {
    key: "pix_payment",
    title: "💳 Pagamento Pix",
    description:
      "**Pedido:** {pedido}\n**Produto:** {produto}\n**Duração:** {duracao}\n**Valor:** {preco}\n\nPague com o QR Code abaixo ou use o código **Pix copia e cola**:\n```\n{pix}\n```\n\nAssim que o pagamento for confirmado, você receberá a key na DM automaticamente.",
    color: "#FEE75C",
    footer: "Aguardando pagamento",
  },
  {
    key: "payment_pending",
    title: "⏳ Pagamento pendente",
    description:
      "**Pedido:** {pedido}\n**Valor:** {preco}\n\nO pagamento ainda não foi identificado. Se você já pagou, aguarde alguns instantes e clique em **Verificar pagamento**.",
    color: "#FEE75C",
    footer: "Pedido {pedido}",
  },
  {
    key: "payment_approved",
    title: "✅ Pagamento aprovado!",
    description:
      "**Pedido:** {pedido}\n**Produto:** {produto}\n**Duração:** {duracao}\n**Valor:** {preco}\n\nSua compra foi confirmada. A entrega da key será feita na sua DM.",
    color: "#57F287",
    footer: "Obrigado pela compra!",
  },
  {
    key: "payment_rejected",
    title: "❌ Pagamento recusado",
    description:
      "**Pedido:** {pedido}\n\nO pagamento não foi aprovado pelo Mercado Pago. Nenhuma cobrança adicional será feita. Você pode tentar novamente pela loja.",
    color: "#ED4245",
    footer: "Pedido {pedido}",
  },
  {
    key: "delivery_success",
    title: "📦 Entrega realizada!",
    description:
      "Compra aprovada!\n\n**Produto:** {produto}\n**Duração:** {duracao}\n\nSua key:\n```\n{key}\n```\n\nObrigado por comprar conosco! 💙",
    color: "#57F287",
    footer: "Pedido {pedido} • {data}",
  },
  {
    key: "delivery_dm_failed",
    title: "⚠️ Não foi possível enviar a DM",
    description:
      "**Pedido:** {pedido}\n\nSua compra foi aprovada, mas não consegui enviar a key na DM (mensagens privadas fechadas?).\n\nAbra suas DMs e clique em **Receber Key** para tentar novamente.",
    color: "#FEE75C",
    footer: "Pedido {pedido}",
  },
  {
    key: "out_of_stock",
    title: "⚠️ Estoque esgotado",
    description:
      "**Produto:** {produto}\n**Duração:** {duracao}\n\nNo momento não há keys disponíveis para esta variação. Tente novamente mais tarde ou escolha outro produto.",
    color: "#ED4245",
    footer: "Estoque esgotado",
  },
  {
    key: "welcome",
    title: "👋 Bem-vindo(a) à {loja}!",
    description: "Olá {cliente}! Use `/loja` para abrir a loja e conferir nossos produtos.",
    color: "#5865F2",
    footer: "{loja}",
  },
  {
    key: "order_cancelled",
    title: "✖️ Pedido cancelado",
    description: "**Pedido:** {pedido}\n\nEste pedido foi cancelado. Nenhuma cobrança será processada.",
    color: "#ED4245",
    footer: "Pedido {pedido}",
  },
  {
    key: "generic_error",
    title: "❌ Ocorreu um erro",
    description: "{erro}",
    color: "#ED4245",
    footer: "Tente novamente em instantes",
  },
];

const DEFAULT_CUSTOM_MESSAGES: Array<{
  name: string;
  title: string;
  description: string;
  color: string;
  footer: string;
  buttons: Array<{ label: string; url?: string; action?: string; emoji?: string }>;
}> = [
  {
    name: "Entrada",
    title: "👋 Bem-vindo(a) à NEXVOLT!",
    description:
      "Que bom ter você por aqui! 💙\n\nA **NEXVOLT Store** é sua loja de painéis de otimização com **entrega automática**, pagamento via **Pix** e suporte dedicado.\n\n🛒 Abra a loja para ver os produtos\n📩 Após o pagamento, sua key chega na DM\n🎧 Precisa de ajuda? Use o canal de suporte\n\nBoa compra e aproveite! ✨",
    color: "#5865F2",
    footer: "NEXVOLT Store • Sua experiência começa aqui",
    buttons: [{ label: "Abrir loja", action: "store", emoji: "🛍️" }],
  },
  {
    name: "Informações",
    title: "ℹ️ Informações",
    description:
      "**NEXVOLT Store** vende painéis de otimização com diferentes durações (horas, semanas, meses ou ano).\n\n⚡ **Entrega automática:** a key é enviada na sua DM assim que o pagamento é confirmado.\n💳 **Pagamento:** Pix pelo Mercado Pago.\n🏷️ **Cargos:** o cargo do produto é adicionado automaticamente no servidor.\n🕐 **Atendimento:** consulte o canal de suporte para horários.\n\n📌 Todos os produtos e preços estão disponíveis em `/loja`.",
    color: "#5865F2",
    footer: "NEXVOLT Store",
    buttons: [{ label: "Abrir loja", action: "store", emoji: "🛍️" }],
  },
  {
    name: "Termos e condições",
    title: "📜 Termos e Condições",
    description:
      "Ao comprar na NEXVOLT você concorda que:\n\n1️⃣ As keys são **únicas** e entregues apenas uma vez ao comprador.\n2️⃣ Após a entrega da key, **não há reembolso**.\n3️⃣ O uso do painel segue as regras do produto adquirido.\n4️⃣ Comprovantes não substituem a confirmação do pagamento: a liberação acontece somente após a aprovação do Mercado Pago.\n5️⃣ Compartilhar ou revender keys é proibido e pode resultar em bloqueio.\n6️⃣ O suporte atende somente o comprador original.\n\n✔️ Ao pagar, você declara ter lido e aceitado estes termos.",
    color: "#5865F2",
    footer: "NEXVOLT Store • Dúvidas no canal de suporte",
    buttons: [],
  },
  {
    name: "Pagamentos",
    title: "💳 Pagamentos",
    description:
      "Aceitamos **Pix** através do **Mercado Pago**.\n\n🔄 Como funciona:\n1. Escolha o produto e a duração em `/loja`.\n2. Clique em **Comprar**.\n3. Pague o QR Code ou o código Pix copia e cola.\n4. Aguarde a confirmação automática.\n5. Receba a key na DM.\n\n⚠️ **Importante:** não aceitamos comprovantes como confirmação. O pedido só é liberado após a aprovação oficial do Mercado Pago.\n\n⏳ Pagamentos pendentes podem levar alguns instantes. Se a DM falhou, use `/meus-pedidos` para receber novamente.",
    color: "#5865F2",
    footer: "NEXVOLT Store • Pagamentos via Mercado Pago",
    buttons: [{ label: "Abrir loja", action: "store", emoji: "🛍️" }],
  },
  {
    name: "Suporte",
    title: "🎧 Suporte",
    description:
      "Precisa de ajuda? Estamos aqui! 💙\n\n📌 Antes de abrir um ticket:\n• Verifique se já recebeu a key em `/meus-pedidos`\n• Confira se suas DMs estão abertas\n• Tenha em mãos o ID do pedido (PED-XXXXXXXX)\n\n🕐 Tempo de resposta: assim que possível. Evite mensagens repetidas.\n\n⚠️ A equipe **nunca** pede sua senha ou token.",
    color: "#5865F2",
    footer: "NEXVOLT Store • Atendimento",
    buttons: [{ label: "Abrir loja", action: "store", emoji: "🛍️" }],
  },
  {
    name: "Regras",
    title: "📌 Regras",
    description:
      "Para manter tudo organizado:\n\n1️⃣ Respeite todos os membros e a equipe.\n2️⃣ Sem spam, divulgação ou conteúdo ilegal.\n3️⃣ Não compartilhe keys ou arquivos do painel.\n4️⃣ Não abra tickets duplicados.\n5️⃣ Comprovantes falsos resultam em banimento.\n6️⃣ Chargeback implica bloqueio permanente.\n\n✅ Seguindo as regras, todos aproveitam melhor. 💙",
    color: "#5865F2",
    footer: "NEXVOLT Store • Regras",
    buttons: [],
  },
];

function seedDefaults(db: DB): void {
  const ts = nowIso();
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    run(db, "INSERT OR IGNORE INTO settings (key, value, updated_at) VALUES (?, ?, ?)", key, value, ts);
  }
  for (const t of DEFAULT_TEMPLATES) {
    run(
      db,
      "INSERT OR IGNORE INTO message_templates (key, title, description, color, image_url, thumbnail_url, footer, updated_at) VALUES (?, ?, ?, ?, NULL, NULL, ?, ?)",
      t.key,
      t.title,
      t.description,
      t.color,
      t.footer,
      ts,
    );
  }
  for (const m of DEFAULT_CUSTOM_MESSAGES) {
    run(
      db,
      "INSERT OR IGNORE INTO custom_messages (name, title, description, color, footer, buttons_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      m.name,
      m.title,
      m.description,
      m.color,
      m.footer,
      JSON.stringify(m.buttons),
      ts,
      ts,
    );
  }
}
