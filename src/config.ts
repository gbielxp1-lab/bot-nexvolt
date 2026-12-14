import "dotenv/config";

export interface AppConfig {
  discordToken: string;
  discordClientId: string;
  discordGuildId: string | null;
  mpAccessToken: string | null;
  mpPublicKey: string | null;
  mpWebhookSecret: string | null;
  mpSandbox: boolean;
  publicBaseUrl: string | null;
  port: number;
  databasePath: string;
  ownerIds: string[];
  enableMemberEvents: boolean;
  enableMessageContent: boolean;
  logLevel: "debug" | "info" | "warn" | "error";
}

let cached: AppConfig | null = null;

export function getConfig(): AppConfig {
  if (cached) return cached;
  const env = process.env;
  const ownerIds = (env.OWNER_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  cached = {
    discordToken: env.DISCORD_TOKEN ?? "",
    discordClientId: env.DISCORD_CLIENT_ID ?? "",
    discordGuildId: env.DISCORD_GUILD_ID?.trim() || null,
    mpAccessToken: env.MERCADOPAGO_ACCESS_TOKEN?.trim() || null,
    mpPublicKey: env.MERCADOPAGO_PUBLIC_KEY?.trim() || null,
    mpWebhookSecret: env.MERCADOPAGO_WEBHOOK_SECRET?.trim() || null,
    mpSandbox: (env.MERCADOPAGO_SANDBOX ?? "false").toLowerCase() === "true",
    publicBaseUrl: env.PUBLIC_BASE_URL?.replace(/\/+$/, "") || null,
    port: Number(env.PORT ?? 3000),
    databasePath: env.DATABASE_PATH?.trim() || "./data/store.db",
    ownerIds,
    enableMemberEvents: (env.ENABLE_MEMBER_EVENTS ?? "false").toLowerCase() === "true",
    enableMessageContent: (env.ENABLE_MESSAGE_CONTENT ?? "false").toLowerCase() === "true",
    logLevel: (["debug", "info", "warn", "error"] as const).includes(
      (env.LOG_LEVEL ?? "info") as never,
    )
      ? ((env.LOG_LEVEL ?? "info") as AppConfig["logLevel"])
      : "info",
  };
  return cached;
}

/** Reset para testes. */
export function resetConfig(): void {
  cached = null;
}

export function assertDiscordConfig(config: AppConfig): void {
  const missing: string[] = [];
  if (!config.discordToken) missing.push("DISCORD_TOKEN");
  if (!config.discordClientId) missing.push("DISCORD_CLIENT_ID");
  if (missing.length > 0) {
    throw new Error(
      `Variaveis de ambiente obrigatorias ausentes: ${missing.join(", ")}. ` +
        `Copie .env.example para .env e preencha os valores.`,
    );
  }
}

export function isMercadoPagoConfigured(config: AppConfig): boolean {
  return Boolean(config.mpAccessToken);
}
