import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Client, GuildMember } from "discord.js";
import { makeDb } from "./helpers";
import { getSetting, setSetting } from "../src/db/repositories/settings";
import {
  applyVerificationRoles,
  consumeChallenge,
  createChallenge,
  deleteWelcomeMessage,
  getRateLimit,
  getVerificationStats,
  handleMemberJoin,
  peekChallenge,
  publishVerificationMessage,
  recordVerificationAttempt,
} from "../src/services/verification-service";
import { handleVerificationModal } from "../src/discord/interactions/verification";
import { getPendingWelcomeMessage, recordWelcomeMessage } from "../src/db/repositories/welcome-messages";

// ---------------------------- fakes ----------------------------

class FakeRole {
  constructor(public id: string) {}
}

class FakeMessage {
  edits = 0;
  deleted = false;
  constructor(
    public id: string,
    public authorId: string,
  ) {}
  get author() {
    return { id: this.authorId };
  }
  async edit(): Promise<void> {
    this.edits++;
  }
  async delete(): Promise<void> {
    this.deleted = true;
  }
}

class FakeChannel {
  store = new Map<string, FakeMessage>();
  sent: Array<{ embeds?: unknown[]; components?: unknown[] }> = [];
  private counter = 0;
  constructor(public id = "canal1") {}
  messages = {
    fetch: async (id: string) => {
      const m = this.store.get(id);
      if (!m) throw new Error("Unknown Message");
      return m;
    },
  };
  isTextBased(): boolean {
    return true;
  }
  async send(payload: { embeds?: unknown[]; components?: unknown[] }): Promise<FakeMessage> {
    const m = new FakeMessage(`v${++this.counter}`, "bot");
    this.store.set(m.id, m);
    this.sent.push(payload);
    return m;
  }
}

function fakeClient(channels: Map<string, FakeChannel>): Client {
  return {
    user: { id: "bot" },
    channels: { fetch: async (id: string) => channels.get(id) ?? null },
  } as unknown as Client;
}

interface FakeMemberOptions {
  id?: string;
  bot?: boolean;
  hasVisitor?: boolean;
  hasVerified?: boolean;
  canManageRoles?: boolean;
  hierarchyAbove?: boolean;
  guildRoles?: FakeRole[];
}

function fakeMember(opts: FakeMemberOptions = {}): GuildMember & { added: string[]; removed: string[] } {
  const added: string[] = [];
  const removed: string[] = [];
  const cache = new Map<string, FakeRole>();
  if (opts.hasVisitor) cache.set("visitante", new FakeRole("visitante"));
  if (opts.hasVerified) cache.set("verificado", new FakeRole("verificado"));
  const guildRoles = new Map((opts.guildRoles ?? [new FakeRole("visitante"), new FakeRole("verificado")]).map((r) => [r.id, r]));
  const member = {
    id: opts.id ?? "u1",
    user: { bot: opts.bot ?? false, displayAvatarURL: () => "https://cdn.example/avatar.png" },
    roles: {
      cache,
      add: async (role: FakeRole) => {
        cache.set(role.id, role);
        added.push(role.id);
      },
      remove: async (role: FakeRole) => {
        cache.delete(role.id);
        removed.push(role.id);
      },
    },
    guild: {
      id: "g1",
      name: "NEXVOLT",
      roles: {
        cache: guildRoles,
        fetch: async (id: string) => guildRoles.get(id) ?? null,
      },
      members: {
        me: {
          permissions: { has: () => opts.canManageRoles ?? true },
          roles: { highest: { comparePositionTo: () => ((opts.hierarchyAbove ?? true) ? 1 : 0) } },
        },
      },
    },
  };
  return Object.assign(member, { added, removed }) as unknown as GuildMember & { added: string[]; removed: string[] };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------- testes ----------------------------

describe("CAPTCHA", () => {
  it("cria desafio de uso unico ligado ao usuario", () => {
    const c = createChallenge("u1", "g1");
    expect(c.answer).toMatch(/^[A-Z2-9]{6}$/);
    expect(peekChallenge(c.id, "u1")?.answer).toBe(c.answer);
    expect(peekChallenge(c.id, "outro")).toBeNull();
    consumeChallenge(c.id);
    expect(peekChallenge(c.id, "u1")).toBeNull();
  });

  it("expira em 5 minutos", () => {
    const c = createChallenge("u1", "g1");
    vi.advanceTimersByTime(5 * 60_000 + 1);
    expect(peekChallenge(c.id, "u1")).toBeNull();
  });
});

describe("protecao contra spam", () => {
  it("bloqueia apos o limite de tentativas erradas na janela", () => {
    const db = makeDb();
    expect(getRateLimit(db, "g1", "u1").limited).toBe(false);
    for (let i = 0; i < 5; i++) recordVerificationAttempt(db, "g1", "u1", "failed");
    const rate = getRateLimit(db, "g1", "u1");
    expect(rate.limited).toBe(true);
    expect(rate.attempts).toBe(5);

    // apos a janela de 10 minutos libera
    vi.advanceTimersByTime(10 * 60_000 + 1);
    expect(getRateLimit(db, "g1", "u1").limited).toBe(false);
  });

  it("conta estatisticas por status", () => {
    const db = makeDb();
    recordVerificationAttempt(db, "g1", "u1", "success");
    recordVerificationAttempt(db, "g1", "u2", "success");
    recordVerificationAttempt(db, "g1", "u2", "failed");
    recordVerificationAttempt(db, "g1", "u3", "blocked");
    const stats = getVerificationStats(db);
    expect(stats.success).toBe(2);
    expect(stats.uniqueVerified).toBe(2);
    expect(stats.failed).toBe(1);
    expect(stats.blocked).toBe(1);
  });
});

describe("cargos da verificacao", () => {
  it("remove visitante e adiciona verificado", async () => {
    const db = makeDb();
    setSetting(db, "verification_verified_role_id", "verificado");
    setSetting(db, "verification_visitor_role_id", "visitante");
    const member = fakeMember({ hasVisitor: true });
    const result = await applyVerificationRoles(member, db);
    expect(result.ok).toBe(true);
    expect(result.visitorRemoved).toBe(true);
    expect(result.verifiedAdded).toBe(true);
    expect(member.removed).toEqual(["visitante"]);
    expect(member.added).toEqual(["verificado"]);
  });

  it("nao adiciona cargo duplicado", async () => {
    const db = makeDb();
    setSetting(db, "verification_verified_role_id", "verificado");
    const member = fakeMember({ hasVerified: true });
    const result = await applyVerificationRoles(member, db);
    expect(result.ok).toBe(true);
    expect(result.verifiedAdded).toBe(false);
    expect(member.added).toEqual([]);
  });

  it("falha com mensagem clara sem cargo configurado, sem permissao ou hierarquia menor", async () => {
    const db = makeDb();
    const noRole = await applyVerificationRoles(fakeMember(), db);
    expect(noRole.ok).toBe(false);
    expect(noRole.error).toContain("Cargo de verificado");

    setSetting(db, "verification_verified_role_id", "verificado");
    const noPerm = await applyVerificationRoles(fakeMember({ canManageRoles: false }), db);
    expect(noPerm.ok).toBe(false);
    expect(noPerm.error).toContain("Gerenciar Cargos");

    const hierarchy = await applyVerificationRoles(fakeMember({ hierarchyAbove: false }), db);
    expect(hierarchy.ok).toBe(false);
    expect(hierarchy.error).toContain("ACIMA");
  });
});

describe("entrada de membros", () => {
  it("adiciona cargo visitante e envia boas-vindas no canal de verificacao", async () => {
    const db = makeDb();
    setSetting(db, "verification_enabled", "1");
    setSetting(db, "verification_visitor_role_id", "visitante");
    setSetting(db, "verification_channel_id", "canal1");
    const channel = new FakeChannel();
    const client = fakeClient(new Map([["canal1", channel]]));
    const member = fakeMember();

    await handleMemberJoin(client, db, member);
    expect(member.added).toEqual(["visitante"]);
    expect(channel.sent).toHaveLength(1);
  });

  it("ignora bots e sistema desativado", async () => {
    const db = makeDb();
    const channel = new FakeChannel();
    const client = fakeClient(new Map([["canal1", channel]]));

    await handleMemberJoin(client, db, fakeMember({ bot: true }));
    expect(channel.sent).toHaveLength(0);

    setSetting(db, "verification_enabled", "0");
    setSetting(db, "verification_channel_id", "canal1");
    await handleMemberJoin(client, db, fakeMember());
    expect(channel.sent).toHaveLength(0);
  });
});

describe("publicacao do painel de verificacao", () => {
  it("publica uma vez e atualiza no lugar depois", async () => {
    const db = makeDb();
    setSetting(db, "verification_channel_id", "canal1");
    const channel = new FakeChannel();
    const client = fakeClient(new Map([["canal1", channel]]));

    const first = await publishVerificationMessage(client, db);
    expect(first.action).toBe("created");
    expect(channel.sent).toHaveLength(1);
    expect(getSetting(db, "verification_message_id")).toBe("v1");

    const second = await publishVerificationMessage(client, db);
    expect(second.action).toBe("edited");
    expect(channel.sent).toHaveLength(1);
    expect(channel.store.get("v1")?.edits).toBe(1);
  });

  it("ao trocar de canal remove a mensagem antiga do bot e publica no novo", async () => {
    const db = makeDb();
    setSetting(db, "verification_channel_id", "canal1");
    const c1 = new FakeChannel();
    const c2 = new FakeChannel();
    const client = fakeClient(new Map([["canal1", c1], ["canal2", c2]]));
    await publishVerificationMessage(client, db);

    setSetting(db, "verification_channel_id", "canal2");
    const result = await publishVerificationMessage(client, db);
    expect(result.action).toBe("created");
    expect(c1.store.get("v1")?.deleted).toBe(true);
    expect(c2.sent).toHaveLength(1);
  });
});

describe("boas-vindas apagadas apos a verificacao", () => {
  function setupJoin() {
    const db = makeDb();
    setSetting(db, "verification_enabled", "1");
    setSetting(db, "verification_visitor_role_id", "visitante");
    setSetting(db, "verification_verified_role_id", "verificado");
    setSetting(db, "verification_channel_id", "canal1");
    const channel = new FakeChannel("canal1");
    const client = fakeClient(new Map([["canal1", channel]]));
    return { db, channel, client };
  }

  function fakeModal(member: ReturnType<typeof fakeMember>, client: Client, answer: string, challengeId: string) {
    const edited: any[] = [];
    const replied: any[] = [];
    const interaction = {
      customId: `verify:modal:${challengeId}`,
      user: { id: member.id },
      guildId: "g1",
      member,
      client,
      fields: { getTextInputValue: () => answer },
      deferReply: async () => {},
      editReply: async (p: unknown) => { edited.push(p); },
      reply: async (p: unknown) => { replied.push(p); },
    };
    return { interaction: interaction as never, edited, replied };
  }

  it("registra a mensagem de boas-vindas no banco ao entrar", async () => {
    const { db, channel, client } = setupJoin();
    const member = fakeMember({ hasVisitor: true });
    await handleMemberJoin(client, db, member);
    expect(channel.sent).toHaveLength(1);
    expect(getPendingWelcomeMessage(db, "g1", member.id)?.message_id).toBe("v1");
  });

  it("exclui a boas-vindas apos verificacao bem-sucedida", async () => {
    const { db, channel, client } = setupJoin();
    const member = fakeMember({ hasVisitor: true });
    await handleMemberJoin(client, db, member);
    const challenge = createChallenge(member.id, "g1");
    const { interaction, edited } = fakeModal(member, client, challenge.answer, challenge.id);

    await handleVerificationModal(interaction, db);

    expect(channel.store.get("v1")?.deleted).toBe(true);
    expect(getPendingWelcomeMessage(db, "g1", member.id)).toBeUndefined();
    expect(member.added).toContain("verificado");
    expect(member.removed).toContain("visitante");
    expect(JSON.stringify(edited[0])).toContain("Verificação concluída");
  });

  it("nao exclui a boas-vindas quando o CAPTCHA esta errado", async () => {
    const { db, channel, client } = setupJoin();
    const member = fakeMember({ hasVisitor: true });
    await handleMemberJoin(client, db, member);
    const challenge = createChallenge(member.id, "g1");
    const { interaction } = fakeModal(member, client, "XXXXXX", challenge.id);

    await handleVerificationModal(interaction, db);

    expect(channel.store.get("v1")?.deleted).toBe(false);
    expect(getPendingWelcomeMessage(db, "g1", member.id)).toBeDefined();
  });

  it("nao gera erro se a mensagem de boas-vindas ja foi excluida", async () => {
    const { db, channel, client } = setupJoin();
    const member = fakeMember({ hasVisitor: true });
    await handleMemberJoin(client, db, member);
    channel.store.delete("v1");

    const result = await deleteWelcomeMessage(client, db, "g1", member.id);
    expect(result).toBe(false);
    expect(getPendingWelcomeMessage(db, "g1", member.id)).toBeUndefined();
  });

  it("nunca exclui mensagem de outro autor", async () => {
    const { db, channel, client } = setupJoin();
    channel.store.set("v9", new FakeMessage("v9", "outro-autor"));
    recordWelcomeMessage(db, "g1", "u9", "canal1", "v9");

    const result = await deleteWelcomeMessage(client, db, "g1", "u9");
    expect(result).toBe(false);
    expect(channel.store.get("v9")?.deleted).toBe(false);
  });

  it("apaga a mensagem de boas-vindas apos 5 segundos", async () => {
    const { db, channel, client } = setupJoin();
    const member = fakeMember({ hasVisitor: true });
    await handleMemberJoin(client, db, member);
    expect(channel.store.get("v1")?.deleted).toBe(false);

    await vi.advanceTimersByTimeAsync(5_000);

    expect(channel.store.get("v1")?.deleted).toBe(true);
    expect(getPendingWelcomeMessage(db, "g1", member.id)).toBeUndefined();
  });
});
