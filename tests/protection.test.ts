import { describe, expect, it } from "vitest";
import { ChannelType, PermissionFlagsBits, type Client, type Guild, type GuildMember, type Message } from "discord.js";
import { makeDb } from "./helpers";
import { setSetting } from "../src/db/repositories/settings";
import {
  cleanupUserMessages,
  containsLink,
  getProtectionConfig,
  handleLinkGuardMessage,
  handleProtectionMessage,
  isProtectedMember,
  shouldTriggerProtection,
} from "../src/services/protection-service";
import { getLinkGuardStats, getProtectionStats, listIncidents } from "../src/db/repositories/protection";

// ---------------------------- fakes ----------------------------

function fakeMember(
  opts: { id?: string; bot?: boolean; admin?: boolean; roleIds?: string[]; timeoutShouldFail?: boolean } = {},
): GuildMember & { timeouts: number[] } {
  const timeouts: number[] = [];
  const member = {
    id: opts.id ?? "u1",
    user: { bot: opts.bot ?? false },
    guild: { ownerId: "owner" },
    permissions: {
      has: (bit: bigint) => (opts.admin ?? false) && bit === PermissionFlagsBits.Administrator,
    },
    roles: { cache: new Map((opts.roleIds ?? []).map((id) => [id, { id }])) },
    timeout: async (ms: number) => {
      if (opts.timeoutShouldFail) throw new Error("Missing Permissions");
      timeouts.push(ms);
    },
  };
  return Object.assign(member, { timeouts }) as unknown as GuildMember & { timeouts: number[] };
}

class FakeMessage {
  deleted = false;
  constructor(
    public id: string,
    public author: { id: string },
    private failDelete = false,
  ) {}
  async delete(): Promise<void> {
    if (this.failDelete) throw new Error("Missing Permissions");
    this.deleted = true;
  }
}

class FakeChannel {
  messagesList: FakeMessage[] = [];
  sent: unknown[] = [];
  sentMessages = new Map<string, { id: string; edit: (p: unknown) => Promise<void>; edits: unknown[] }>();
  permissionsOk = true;
  fetchError: Error | null = null;
  private sentCount = 0;
  constructor(
    public id: string,
    public name = id,
    public type: number = ChannelType.GuildText,
  ) {}
  isTextBased(): boolean {
    return true;
  }
  permissionsFor(): { has: () => boolean } {
    return { has: () => this.permissionsOk };
  }
  messages = {
    fetch: async (arg: { limit?: number; before?: string } | string = {}) => {
      if (typeof arg === "string") {
        const message = this.sentMessages.get(arg);
        if (!message) throw new Error("Unknown Message");
        return message;
      }
      if (this.fetchError) throw this.fetchError;
      let list = [...this.messagesList].sort((a, b) => Number(b.id) - Number(a.id));
      if (arg.before) list = list.filter((m) => Number(m.id) < Number(arg.before));
      const page = list.slice(0, arg.limit ?? 100);
      const map = new Map(page.map((m) => [m.id, m]));
      return Object.assign(map, { last: () => page[page.length - 1] });
    },
  };
  async send(payload: unknown): Promise<{ id: string; channelId: string; edit: (p: unknown) => Promise<void> }> {
    this.sent.push(payload);
    const id = `sent-${++this.sentCount}`;
    const record = { id, edits: [] as unknown[], edit: async (p: unknown) => { record.edits.push(p); } };
    this.sentMessages.set(id, record);
    return { ...record, channelId: this.id };
  }
}

class FakeGuild {
  id = "g1";
  ownerId = "owner";
  banned: string[] = [];
  banShouldFail = false;
  members = {
    me: {},
    ban: async (id: string) => {
      if (this.banShouldFail) throw new Error("Missing Permissions");
      this.banned.push(id);
    },
  };
  channels = {
    cache: new Map<string, FakeChannel>(),
    fetchActiveThreads: async () => ({ threads: new Map() }),
  };
}

function fakeClient(channels: Map<string, FakeChannel>): Client {
  return {
    user: { id: "bot" },
    channels: { fetch: async (id: string) => channels.get(id) ?? null },
  } as unknown as Client;
}

function fakeTriggerMessage(
  guild: FakeGuild,
  opts: {
    member?: GuildMember | null;
    channelId?: string;
    id?: string;
    webhookId?: string | null;
    dm?: FakeChannel | null;
    content?: string;
    embeds?: unknown[];
    channel?: { isThread: () => boolean; parentId: string | null };
    deleteFails?: boolean;
  } = {},
): Message & { deleted: { value: boolean } } {
  const deleted = { value: false };
  const message = {
    id: opts.id ?? "msg-1",
    channelId: opts.channelId ?? "protect1",
    content: opts.content ?? "conteudo",
    embeds: opts.embeds ?? [],
    channel: opts.channel ?? { isThread: () => false, parentId: null },
    inGuild: () => true,
    author: {
      id: "intruder",
      bot: false,
      tag: "intruder#0001",
      username: "intruder",
      createDM: async () => {
        if (!opts.dm) throw new Error("Cannot send messages to this user");
        return opts.dm;
      },
    },
    webhookId: opts.webhookId ?? null,
    member: opts.member === undefined ? fakeMember({ id: "intruder" }) : opts.member,
    guild,
    delete: async () => {
      if (opts.deleteFails) throw new Error("Missing Permissions");
      deleted.value = true;
    },
  };
  return Object.assign(message, { deleted }) as unknown as Message & { deleted: { value: boolean } };
}

function setupProtection() {
  const db = makeDb();
  setSetting(db, "protection_enabled", "1");
  setSetting(db, "protection_channel_id", "protect1");
  setSetting(db, "protection_log_channel_id", "logs1");
  const protect = new FakeChannel("protect1");
  const logs = new FakeChannel("logs1");
  const general = new FakeChannel("general");
  const dm = new FakeChannel("dm-intruder");
  const channels = new Map([
    ["protect1", protect],
    ["logs1", logs],
    ["general", general],
    ["dm-intruder", dm],
  ]);
  const guild = new FakeGuild();
  guild.channels.cache.set("general", general);
  const client = fakeClient(channels);
  return { db, guild, client, protect, logs, general, dm };
}

// ---------------------------- testes ----------------------------

describe("decisao de acionar a protecao", () => {
  const config = {
    enabled: true,
    channelId: "protect1",
    roleIds: ["staff-role"],
    logChannelId: "logs1",
  };

  it("aciona para membro comum no canal configurado", () => {
    expect(shouldTriggerProtection(fakeTriggerMessage(new FakeGuild()), config, "bot").trigger).toBe(true);
  });

  it("ignora o proprio bot, bots, webhooks, admins e cargos protegidos", () => {
    const guild = new FakeGuild();
    const self = fakeTriggerMessage(guild);
    (self as unknown as { author: { id: string } }).author.id = "bot";
    expect(shouldTriggerProtection(self, config, "bot").trigger).toBe(false);

    const botMember = fakeTriggerMessage(guild, { member: fakeMember({ bot: true }) });
    expect(shouldTriggerProtection(botMember, config, "bot").trigger).toBe(false);

    const webhook = fakeTriggerMessage(guild, { webhookId: "wh1" });
    expect(shouldTriggerProtection(webhook, config, "bot").trigger).toBe(false);

    const admin = fakeTriggerMessage(guild, { member: fakeMember({ admin: true }) });
    expect(shouldTriggerProtection(admin, config, "bot").trigger).toBe(false);

    const staff = fakeTriggerMessage(guild, { member: fakeMember({ roleIds: ["staff-role"] }) });
    expect(shouldTriggerProtection(staff, config, "bot").trigger).toBe(false);
  });

  it("ignora outros canais e sistema desativado", () => {
    expect(shouldTriggerProtection(fakeTriggerMessage(new FakeGuild(), { channelId: "general" }), config, "bot").trigger).toBe(false);
    expect(shouldTriggerProtection(fakeTriggerMessage(new FakeGuild()), { ...config, enabled: false }, "bot").trigger).toBe(false);
  });

  it("aciona para GIF/sticker (mensagem sem texto)", () => {
    const gif = fakeTriggerMessage(new FakeGuild(), { content: "", embeds: [{ type: "gifv" }] });
    expect(shouldTriggerProtection(gif, config, "bot").trigger).toBe(true);
  });

  it("aciona em thread do canal armadilha e ignora threads de outros canais", () => {
    const trapThread = fakeTriggerMessage(new FakeGuild(), {
      channelId: "thread1",
      channel: { isThread: () => true, parentId: "protect1" },
    });
    expect(shouldTriggerProtection(trapThread, config, "bot").trigger).toBe(true);

    const otherThread = fakeTriggerMessage(new FakeGuild(), {
      channelId: "thread2",
      channel: { isThread: () => true, parentId: "general" },
    });
    expect(shouldTriggerProtection(otherThread, config, "bot").trigger).toBe(false);
  });

  it("cargo protegido tem prioridade mesmo com varios cargos", () => {
    const member = fakeMember({ roleIds: ["a", "staff-role", "b"] });
    expect(isProtectedMember(member, ["staff-role"]).protected).toBe(true);
    expect(isProtectedMember(fakeMember({ roleIds: ["a"] }), ["staff-role"]).protected).toBe(false);
  });
});

describe("limpeza de mensagens", () => {
  it("apaga somente mensagens do usuario, paginando o historico", async () => {
    const guild = new FakeGuild();
    const channel = new FakeChannel("c1");
    // 120 mensagens do alvo + 30 de outros (forca mais de uma pagina)
    for (let i = 0; i < 150; i++) {
      channel.messagesList.push(new FakeMessage(String(1000 + i), { id: i % 5 === 0 ? "intruder" : "outro" }));
    }
    guild.channels.cache.set("c1", channel);

    const result = await cleanupUserMessages(fakeClient(new Map()), guild as unknown as Guild, "intruder");
    expect(result.found).toBe(30);
    expect(result.deleted).toBe(30);
    expect(result.failed).toBe(0);
    expect(result.status).toBe("completed");
    expect(channel.messagesList.every((m) => (m.author.id === "intruder" ? m.deleted : !m.deleted))).toBe(true);
  });

  it("continua nos outros canais quando um canal falha e reporta a falha", async () => {
    const guild = new FakeGuild();
    const ok = new FakeChannel("ok");
    ok.messagesList.push(new FakeMessage("1", { id: "intruder" }));
    const broken = new FakeChannel("broken");
    broken.fetchError = new Error("Missing Access");
    const denied = new FakeChannel("denied");
    denied.permissionsOk = false;
    guild.channels.cache.set("ok", ok);
    guild.channels.cache.set("broken", broken);
    guild.channels.cache.set("denied", denied);

    const result = await cleanupUserMessages(fakeClient(new Map()), guild as unknown as Guild, "intruder");
    expect(result.deleted).toBe(1);
    expect(result.channelsFailed.map((f) => f.channelId).sort()).toEqual(["broken", "denied"]);
    expect(result.status).toBe("partial"); // nunca afirma que apagou tudo
  });

  it("conta mensagens que nao puderam ser excluidas", async () => {
    const guild = new FakeGuild();
    const channel = new FakeChannel("c1");
    channel.messagesList.push(new FakeMessage("1", { id: "intruder" }), new FakeMessage("2", { id: "intruder" }, true));
    guild.channels.cache.set("c1", channel);
    const result = await cleanupUserMessages(fakeClient(new Map()), guild as unknown as Guild, "intruder");
    expect(result.found).toBe(2);
    expect(result.deleted).toBe(1);
    expect(result.failed).toBe(1);
  });
});

describe("fluxo completo de uma ocorrencia", () => {
  it("bane, envia aviso por DM, registra o log e limpa o canal armadilha", async () => {
    const { db, guild, client, protect, logs, dm } = setupProtection();
    const message = fakeTriggerMessage(guild, { dm });
    await handleProtectionMessage(client, db, message);
    // aguarda a limpeza em segundo plano
    await new Promise((r) => setTimeout(r, 50));

    expect(guild.banned).toEqual(["intruder"]);
    expect(message.deleted.value).toBe(true); // canal armadilha limpo
    expect(protect.sent).toHaveLength(0); // nada e postado no canal armadilha
    expect(dm.sent).toHaveLength(1); // aviso na DM do banido
    expect(JSON.stringify(dm.sent[0])).toContain("Banimento Automático");
    expect(JSON.stringify(dm.sent[0])).toContain("intruder");
    expect(JSON.stringify(dm.sent[0])).toContain("Processando");
    const dmRecord = [...dm.sentMessages.values()][0];
    expect(JSON.stringify(dmRecord.edits)).toContain("Banimento permanente");
    expect(logs.sent.length).toBeGreaterThanOrEqual(1);

    const incidents = listIncidents(db);
    expect(incidents).toHaveLength(1);
    expect(incidents[0].ban_status).toBe("banned");
    expect(incidents[0].cleanup_status).toBe("completed");
    expect(incidents[0].notice_channel_id).toBe("dm-intruder");
    expect(getProtectionStats(db).banned).toBe(1);
  });

  it("nao bane membro com cargo protegido, mas limpa o canal", async () => {
    const { db, guild, client, protect, dm } = setupProtection();
    setSetting(db, "protection_role_ids", "staff-role");
    const message = fakeTriggerMessage(guild, {
      member: fakeMember({ id: "staff", roleIds: ["staff-role"] }),
      dm,
    });
    await handleProtectionMessage(client, db, message);
    expect(message.deleted.value).toBe(true);
    expect(guild.banned).toHaveLength(0);
    expect(protect.sent).toHaveLength(0);
    expect(dm.sent).toHaveLength(0);
    expect(listIncidents(db)).toHaveLength(0);
  });

  it("nao processa duas vezes a mesma ocorrencia", async () => {
    const { db, guild, client, dm } = setupProtection();
    const message = fakeTriggerMessage(guild, { dm });
    await handleProtectionMessage(client, db, message);
    await new Promise((r) => setTimeout(r, 20));
    await handleProtectionMessage(client, db, message); // mesma mensagem
    await new Promise((r) => setTimeout(r, 20));
    expect(guild.banned).toEqual(["intruder"]);
    expect(listIncidents(db)).toHaveLength(1);
    expect(dm.sent).toHaveLength(1);
  });

  it("registra falha de banimento sem afirmar que baniu", async () => {
    const { db, guild, client, dm } = setupProtection();
    guild.banShouldFail = true;
    await handleProtectionMessage(client, db, fakeTriggerMessage(guild, { dm }));
    await new Promise((r) => setTimeout(r, 50));

    const incident = listIncidents(db)[0];
    expect(incident.ban_status).toBe("failed");
    expect(incident.ban_error).toContain("Missing Permissions");
    const dmRecord = [...dm.sentMessages.values()][0];
    const finalNotice = JSON.stringify(dmRecord.edits);
    expect(finalNotice).toContain("não aplicado");
    expect(finalNotice).not.toContain("Banimento permanente");
    // o aviso inicial nunca afirma banimento antes de acontecer
    expect(JSON.stringify(dm.sent[0])).not.toContain("Banimento permanente");
  });

  it("bane quem envia GIF no canal armadilha", async () => {
    const { db, guild, client, dm } = setupProtection();
    const message = fakeTriggerMessage(guild, { dm, content: "", embeds: [{ type: "gifv" }] });
    await handleProtectionMessage(client, db, message);
    await new Promise((r) => setTimeout(r, 50));
    expect(guild.banned).toEqual(["intruder"]);
    expect(listIncidents(db)).toHaveLength(1);
  });

  it("nao quebra o fluxo quando a DM esta bloqueada", async () => {
    const { db, guild, client } = setupProtection();
    // sem dm: createDM lanca erro
    await handleProtectionMessage(client, db, fakeTriggerMessage(guild));
    await new Promise((r) => setTimeout(r, 50));
    const incident = listIncidents(db)[0];
    expect(incident.ban_status).toBe("banned");
    expect(incident.notice_message_id).toBeNull();
  });

  it("configuracao persiste no banco (sobrevive reinicio)", () => {
    const { db } = setupProtection();
    const config = getProtectionConfig(db);
    expect(config.enabled).toBe(true);
    expect(config.channelId).toBe("protect1");
    expect(config.logChannelId).toBe("logs1");
  });
});

describe("castigo por link", () => {
  it("detecta links em textos", () => {
    expect(containsLink("olha https://exemplo.com/page")).toBe(true);
    expect(containsLink("www.exemplo.com")).toBe(true);
    expect(containsLink("entra discord.gg/abc")).toBe(true);
    expect(containsLink("sem link nenhum")).toBe(false);
  });

  it("aplica timeout de 1 hora e registra a acao", async () => {
    const { db, guild, client, logs } = setupProtection();
    setSetting(db, "linkguard_enabled", "1");
    setSetting(db, "linkguard_timeout_minutes", "60");
    const member = fakeMember({ id: "member1" });
    const message = fakeTriggerMessage(guild, { channelId: "general", member, content: "olha https://exemplo.com" });

    await handleLinkGuardMessage(client, db, message);

    expect(member.timeouts).toEqual([3_600_000]);
    expect(message.deleted.value).toBe(true); // o link tambem e excluido
    expect(getLinkGuardStats(db).applied).toBe(1);
    expect(logs.sent.length).toBeGreaterThanOrEqual(1);
  });

  it("aplica o castigo mesmo quando nao consegue excluir o link", async () => {
    const { db, guild, client } = setupProtection();
    setSetting(db, "linkguard_enabled", "1");
    const member = fakeMember({ id: "member5" });
    const message = fakeTriggerMessage(guild, { channelId: "general", member, content: "https://x.com", deleteFails: true });
    await handleLinkGuardMessage(client, db, message);
    expect(member.timeouts).toHaveLength(1);
    expect(getLinkGuardStats(db).applied).toBe(1);
  });

  it("nao castiga cargo protegido, admin, bot, webhook, sem link ou canal armadilha", async () => {
    const { db, guild, client } = setupProtection();
    setSetting(db, "linkguard_enabled", "1");
    setSetting(db, "protection_role_ids", "staff-role");

    const cases = [
      fakeMember({ id: "staff", roleIds: ["staff-role"] }),
      fakeMember({ id: "admin", admin: true }),
      fakeMember({ id: "botmember", bot: true }),
    ];
    for (const member of cases) {
      await handleLinkGuardMessage(client, db, fakeTriggerMessage(guild, { channelId: "general", member, content: "https://x.com" }));
      expect(member.timeouts).toHaveLength(0);
    }

    const webhookMember = fakeMember({ id: "webhook-user" });
    await handleLinkGuardMessage(client, db, fakeTriggerMessage(guild, { channelId: "general", member: webhookMember, content: "https://x.com", webhookId: "wh1" }));
    expect(webhookMember.timeouts).toHaveLength(0);

    const noLink = fakeMember({ id: "no-link" });
    await handleLinkGuardMessage(client, db, fakeTriggerMessage(guild, { channelId: "general", member: noLink, content: "oi tudo bem" }));
    expect(noLink.timeouts).toHaveLength(0);

    const inTrap = fakeMember({ id: "trap-user" });
    await handleLinkGuardMessage(client, db, fakeTriggerMessage(guild, { channelId: "protect1", member: inTrap, content: "https://x.com" }));
    expect(inTrap.timeouts).toHaveLength(0);
  });

  it("registra falha do castigo sem quebrar o bot", async () => {
    const { db, guild, client } = setupProtection();
    setSetting(db, "linkguard_enabled", "1");
    const member = fakeMember({ id: "member2", timeoutShouldFail: true });
    await handleLinkGuardMessage(client, db, fakeTriggerMessage(guild, { channelId: "general", member, content: "https://x.com" }));
    expect(getLinkGuardStats(db).failed).toBe(1);
  });

  it("nao processa a mesma mensagem duas vezes", async () => {
    const { db, guild, client } = setupProtection();
    setSetting(db, "linkguard_enabled", "1");
    const member = fakeMember({ id: "member3" });
    const message = fakeTriggerMessage(guild, { channelId: "general", member, content: "https://x.com" });
    await handleLinkGuardMessage(client, db, message);
    await handleLinkGuardMessage(client, db, message);
    expect(member.timeouts).toHaveLength(1);
  });

  it("nada acontece com o sistema desativado", async () => {
    const { db, guild, client } = setupProtection();
    const member = fakeMember({ id: "member4" });
    await handleLinkGuardMessage(client, db, fakeTriggerMessage(guild, { channelId: "general", member, content: "https://x.com" }));
    expect(member.timeouts).toHaveLength(0);
  });
});
