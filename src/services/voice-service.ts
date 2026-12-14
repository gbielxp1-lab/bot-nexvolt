import type { Client } from "discord.js";
import { getVoiceConnection, joinVoiceChannel, type VoiceConnection } from "@discordjs/voice";
import type { DB } from "../db/index";
import { getSetting } from "../db/repositories/settings";
import { getConfig } from "../config";
import { logger } from "../logger";

export interface VoiceConnectionLike {
  readonly channelId: string | null;
  readonly status: string;
  destroy(): void;
  onStateChange(listener: (status: string) => void): () => void;
  onError(listener: (error: Error) => void): () => void;
}

export interface VoiceAdapter {
  join(guildId: string, channelId: string): VoiceConnectionLike;
  get(guildId: string): VoiceConnectionLike | undefined;
}

export type VoiceLog = (level: "info" | "warn" | "error", message: string) => void;

export interface VoiceKeeperOptions {
  getGuildId: () => string | null;
  getChannelId: () => string | null;
  adapter: VoiceAdapter;
  watchdogMs?: number;
  retryDelaysMs?: number[];
  log?: VoiceLog;
}

/**
 * Mantem o bot conectado a um canal de voz 24/7:
 * - entra ao iniciar (config persistida no banco sobrevive a reinicios)
 * - reconecta se cair, for desconectado ou movido
 * - nunca sai por conta propria (somente em stop()/desconexao explicita)
 */
export class VoiceKeeper {
  private timer: NodeJS.Timeout | null = null;
  private retryTimer: NodeJS.Timeout | null = null;
  private startTimer: NodeJS.Timeout | null = null;
  private stopped = true;
  private attempts = 0;
  private joinedAt = 0;
  private watched: VoiceConnectionLike | null = null;
  private unsubscribers: Array<() => void> = [];

  constructor(private readonly opts: VoiceKeeperOptions) {}

  private log(level: "info" | "warn" | "error", message: string): void {
    (this.opts.log ?? (() => {}))(level, message);
  }

  start(): void {
    if (!this.stopped) return;
    if (this.startTimer) {
      clearTimeout(this.startTimer);
      this.startTimer = null;
    }
    this.stopped = false;
    this.syncNow();
    this.timer = setInterval(() => this.ensureJoined(), this.opts.watchdogMs ?? 30_000);
    this.timer.unref?.();
  }

  /** Inicia depois de um atraso (ex.: aguardar o gateway hidratar o servidor). */
  startAfter(delayMs: number): void {
    if (!this.stopped || this.startTimer) return;
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      this.start();
    }, delayMs);
    this.startTimer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    if (this.startTimer) clearTimeout(this.startTimer);
    if (this.timer) clearInterval(this.timer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.startTimer = null;
    this.timer = null;
    this.retryTimer = null;
    this.unwatch();
    const guildId = this.opts.getGuildId();
    if (guildId) this.opts.adapter.get(guildId)?.destroy();
  }

  /** Reconcilia com a configuracao atual: entra, ou sai se o canal foi limpo. */
  syncNow(): void {
    if (!this.opts.getChannelId() || !this.opts.getGuildId()) {
      this.disconnect();
      return;
    }
    this.ensureJoined();
  }

  disconnect(): void {
    const guildId = this.opts.getGuildId();
    if (!guildId) return;
    this.unwatch();
    this.opts.adapter.get(guildId)?.destroy();
    this.attempts = 0;
  }

  requestRejoin(delayMs = 1_500): void {
    if (this.stopped) return;
    this.scheduleRetry(delayMs);
  }

  ensureJoined(): void {
    if (this.stopped) return;
    const guildId = this.opts.getGuildId();
    const channelId = this.opts.getChannelId();
    if (!guildId || !channelId) return;

    const existing = this.opts.adapter.get(guildId);
    const connecting = existing?.status === "signalling" || existing?.status === "connecting";
    const healthy =
      existing &&
      existing.channelId === channelId &&
      existing.status !== "destroyed" &&
      existing.status !== "disconnected" &&
      (existing.status === "ready" || (connecting && Date.now() - this.joinedAt < 20_000));
    if (healthy) {
      this.watch(existing);
      return;
    }
    if (existing && connecting && Date.now() - this.joinedAt >= 20_000) {
      this.log("warn", "Conexao de voz nao completou em 20s; recriando a conexao.");
    }

    try {
      this.unwatch();
      existing?.destroy();
      const connection = this.opts.adapter.join(guildId, channelId);
      this.attempts = 0;
      this.joinedAt = Date.now();
      this.watch(connection);
      this.log("info", `Conectado ao canal de voz ${channelId}.`);
    } catch (err) {
      this.attempts++;
      const delays = this.opts.retryDelaysMs ?? [5_000, 15_000, 30_000, 60_000];
      const delay = delays[Math.min(this.attempts - 1, delays.length - 1)];
      this.log(
        "warn",
        `Falha ao entrar no canal de voz (tentativa ${this.attempts}); nova tentativa em ${delay}ms: ${err instanceof Error ? err.message : String(err)}`,
      );
      this.scheduleRetry(delay);
    }
  }

  private watch(connection: VoiceConnectionLike): void {
    if (this.watched === connection) return;
    this.unwatch();
    this.watched = connection;
    this.unsubscribers.push(
      connection.onStateChange((status) => {
        if (this.stopped) return;
        if (status === "ready") {
          this.log("info", "Conexao de voz pronta (handshake concluido).");
          return;
        }
        if (status === "disconnected" || status === "destroyed") {
          this.log("warn", `Conexao de voz ${status}; tentando reconectar.`);
          this.scheduleRetry(2_000);
        }
      }),
    );
    this.unsubscribers.push(
      connection.onError((error) => {
        if (this.stopped) return;
        this.log("error", `Erro na conexao de voz: ${error.message}`);
        this.scheduleRetry(5_000);
      }),
    );
    // O handshake pode concluir antes da inscricao acima: registra o estado atual.
    if (connection.status === "ready") {
      this.log("info", "Conexao de voz pronta (handshake concluido).");
    }
  }

  private unwatch(): void {
    for (const unsubscribe of this.unsubscribers) {
      try {
        unsubscribe();
      } catch {
        // ignora
      }
    }
    this.unsubscribers = [];
    this.watched = null;
  }

  private scheduleRetry(delay: number): void {
    if (this.stopped || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.ensureJoined();
    }, delay);
    this.retryTimer.unref?.();
  }
}

// ------------------------- adaptador Discord -------------------------

function wrapConnection(connection: VoiceConnection): VoiceConnectionLike {
  return {
    get channelId() {
      return connection.joinConfig.channelId;
    },
    get status() {
      return connection.state.status;
    },
    destroy: () => connection.destroy(),
    onStateChange(listener) {
      const handler = (_oldState: unknown, newState: { status: string }) => listener(newState.status);
      connection.on("stateChange", handler);
      return () => {
        connection.off("stateChange", handler);
      };
    },
    onError(listener) {
      const handler = (error: Error) => listener(error);
      connection.on("error", handler);
      return () => {
        connection.off("error", handler);
      };
    },
  };
}

export function createDiscordVoiceAdapter(client: Client): VoiceAdapter {
  const wrappers = new WeakMap<VoiceConnection, VoiceConnectionLike>();
  const wrap = (connection: VoiceConnection): VoiceConnectionLike => {
    let wrapper = wrappers.get(connection);
    if (!wrapper) {
      wrapper = wrapConnection(connection);
      wrappers.set(connection, wrapper);
    }
    return wrapper;
  };
  return {
    join(guildId, channelId) {
      const guild = client.guilds.cache.get(guildId);
      if (!guild) throw new Error(`Servidor ${guildId} nao encontrado.`);
      const connection = joinVoiceChannel({
        channelId,
        guildId,
        adapterCreator: guild.voiceAdapterCreator,
        selfMute: true,
        selfDeaf: true,
      });
      return wrap(connection);
    },
    get(guildId) {
      const connection = getVoiceConnection(guildId);
      return connection ? wrap(connection) : undefined;
    },
  };
}

// ------------------------- instancia ativa -------------------------

let activeKeeper: VoiceKeeper | null = null;

export function getActiveVoiceKeeper(): VoiceKeeper | null {
  return activeKeeper;
}

export function startVoiceKeeper(client: Client, db: DB): VoiceKeeper {
  const keeper = new VoiceKeeper({
    getGuildId: () => getConfig().discordGuildId ?? client.guilds.cache.first()?.id ?? null,
    getChannelId: () => getSetting(db, "voice_channel_id") || null,
    adapter: createDiscordVoiceAdapter(client),
    log: (level, message) => logger[level](`[voice] ${message}`),
  });
  // O gateway precisa de alguns segundos apos o login para disponibilizar o servidor;
  // entrar tarde demais cedo demais deixa o handshake de voz preso.
  keeper.startAfter(5_000);
  activeKeeper = keeper;

  client.on("voiceStateUpdate", (oldState, newState) => {
    if (!client.user || newState.member?.id !== client.user.id) return;
    const target = getSetting(db, "voice_channel_id");
    if (!target) return;
    if (newState.channelId !== target) {
      logger.warn(
        `[voice] Bot saiu/mudou de canal (${newState.channelId ?? "desconectado"}); retornando ao canal ${target}.`,
      );
      keeper.requestRejoin(1_500);
    } else if (oldState.channelId !== newState.channelId) {
      keeper.ensureJoined();
    }
  });

  return keeper;
}
