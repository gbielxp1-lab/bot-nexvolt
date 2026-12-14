import { describe, expect, it, vi } from "vitest";
import { ChannelType, PermissionFlagsBits, type Client, type Guild, type GuildMember, type User } from "discord.js";
import { makeDb, seedVariant } from "./helpers";
import { setSetting } from "../src/db/repositories/settings";
import { addKeys, countKeys } from "../src/db/repositories/keys";
import { getTicket, getTicketByChannel, listBoosterRedemptions } from "../src/db/repositories/tickets";
import {
  approveBoosterBenefit,
  buildTicketOverwrites,
  claimTicketAsStaff,
  closeTicket,
  isTicketStaff,
  openTicket,
  reopenTicket,
  requestBoosterBenefit,
  ticketChannelName,
} from "../src/services/ticket-service";
import { scheduleEphemeralDeletion } from "../src/discord/interactions/tickets";

// ---------------------------- fakes ----------------------------

class FakeMessage {
  createdAt = new Date("2026-12-13T12:00:00Z");
  embeds: unknown[] = [];
  attachments = new Map();
  content = "mensagem de teste";
  author = { id: "u1", tag: "user#0001" };
  constructor(public id: string) {}
}

class FakeTicketChannel {
  sent: unknown[] = [];
  overwrites: Array<{ id: string; options: unknown }> = [];
  deletedOverwrites: string[] = [];
  nameEdited: string | null = null;
  deleted = false;
  messagesList: FakeMessage[] = [];
  private counter = 0;
  constructor(public id = "t1", public name = "ticket-0001") {}
  isTextBased() {
    return true;
  }
  messages = {
    fetch: async (arg: { limit?: number; before?: string } | string = {}) => {
      if (typeof arg === "string") {
        const found = this.sentMessages.get(arg);
        if (!found) throw new Error("Unknown Message");
        return found;
      }
      const list = [...this.messagesList].sort((a, b) => Number(b.id) - Number(a.id));
      const filtered = arg.before ? list.filter((m) => Number(m.id) < Number(arg.before)) : list;
      const page = filtered.slice(0, arg.limit ?? 100);
      const map = new Map(page.map((m) => [m.id, m]));
      return Object.assign(map, { last: () => page[page.length - 1] });
    },
  };
  sentMessages = new Map<string, { id: string; edit: () => Promise<void> }>();
  async send(payload: unknown) {
    this.sent.push(payload);
    const id = `msg${++this.counter}`;
    this.sentMessages.set(id, { id, edit: async () => undefined });
    return { id };
  }
  permissionOverwrites = {
    edit: async (id: string, options: unknown) => {
      this.overwrites.push({ id, options });
    },
    delete: async (id: string) => {
      this.deletedOverwrites.push(id);
    },
  };
  async setName(name: string) {
    this.nameEdited = name;
    this.name = name;
    return this;
  }
  async delete() {
    this.deleted = true;
  }
}

class FakeGuild {
  id = "g1";
  roles = { everyone: { id: "everyone" } };
  members = { me: { permissions: { has: () => true } } };
  created: Array<Record<string, unknown>> = [];
  ticketChannel = new FakeTicketChannel();
  channels = {
    fetch: async (id: string) => {
      if (id === "cat1") return { id: "cat1", type: ChannelType.GuildCategory };
      return null;
    },
    create: async (opts: Record<string, unknown>) => {
      this.created.push(opts);
      return this.ticketChannel;
    },
  };
}

function fakeClient(extraChannels: Map<string, FakeTicketChannel> = new Map()): Client {
  return {
    user: { id: "bot" },
    users: { fetch: async () => ({ send: async () => ({ id: "dm1" }) }) },
    channels: { fetch: async (id: string) => extraChannels.get(id) ?? null },
  } as unknown as Client;
}

const user = { id: "u1", tag: "user#0001", username: "user" } as User;

function fakeMember(opts: { id?: string; admin?: boolean; roleIds?: string[] } = {}): GuildMember {
  return {
    id: opts.id ?? "staff",
    user: { bot: false },
    roles: { cache: new Map((opts.roleIds ?? []).map((r) => [r, { id: r }])) },
    permissions: {
      has: (bit: bigint) => (opts.admin ?? false) && bit === PermissionFlagsBits.Administrator,
    },
  } as unknown as GuildMember;
}

// ---------------------------- testes ----------------------------

describe("permissoes dos tickets", () => {
  it("nega @everyone e libera dono, bot e equipe", () => {
    const overwrites = buildTicketOverwrites({
      everyoneId: "everyone",
      userId: "u1",
      botId: "bot",
      staffRoleIds: ["staff", "staff"],
    });
    const byId = new Map(overwrites.map((o) => [String(o.id), o]));
    expect((byId.get("everyone") as { deny?: unknown }).deny).toContain(PermissionFlagsBits.ViewChannel);
    expect((byId.get("u1") as { allow?: unknown }).allow).toContain(PermissionFlagsBits.SendMessages);
    expect((byId.get("bot") as { allow?: unknown }).allow).toContain(PermissionFlagsBits.ManageChannels);
    expect(overwrites.filter((o) => String(o.id) === "staff")).toHaveLength(1);
  });

  it("reconhece a equipe por cargo, admin ou dono", () => {
    const db = makeDb();
    setSetting(db, "tickets_staff_role_ids", "staff");
    expect(isTicketStaff(db, fakeMember({ roleIds: ["staff"] }), "x")).toBe(true);
    expect(isTicketStaff(db, fakeMember({ admin: true }), "x")).toBe(true);
    expect(isTicketStaff(db, fakeMember({ roleIds: ["outro"] }), "x")).toBe(false);
  });

  it("gera nomes organizados", () => {
    expect(ticketChannelName(1)).toBe("ticket-0001");
    expect(ticketChannelName(42)).toBe("ticket-0042");
  });
});

describe("abertura de tickets", () => {
  it("cria canal privado na categoria, registra no banco e envia mensagem inicial", async () => {
    const db = makeDb();
    setSetting(db, "tickets_enabled", "1");
    setSetting(db, "tickets_category_id", "cat1");
    const guild = new FakeGuild();
    const result = await openTicket(fakeClient(), db, guild as unknown as Guild, user, "suporte");
    expect(result.ok).toBe(true);
    expect(guild.created[0].parent).toBe("cat1");
    expect(String(guild.created[0].name)).toBe("ticket-0001");
    const ticket = getTicketByChannel(db, "t1");
    expect(ticket?.user_id).toBe("u1");
    expect(ticket?.category).toBe("suporte");
    expect(guild.ticketChannel.sent).toHaveLength(1);
    expect(JSON.stringify(guild.ticketChannel.sent[0])).toContain("ticket:claim:");
  });

  it("impede exceder o limite de tickets por usuario", async () => {
    const db = makeDb();
    setSetting(db, "tickets_enabled", "1");
    setSetting(db, "tickets_category_id", "cat1");
    setSetting(db, "tickets_max_per_user", "1");
    const guild = new FakeGuild();
    const client = fakeClient();
    expect((await openTicket(client, db, guild as unknown as Guild, user, "suporte")).ok).toBe(true);
    const second = await openTicket(fakeClient() as Client, db, guild as unknown as Guild, user, "keys");
    expect(second.ok).toBe(false);
    expect(second.error).toContain("limite");
  });

  it("recusa quando desativado ou sem categoria", async () => {
    const db = makeDb();
    const guild = new FakeGuild();
    expect((await openTicket(fakeClient(), db, guild as unknown as Guild, user, "suporte")).ok).toBe(false);
    setSetting(db, "tickets_enabled", "1");
    expect((await openTicket(fakeClient(), db, guild as unknown as Guild, user, "suporte")).ok).toBe(false);
  });
});

describe("gerenciamento", () => {
  function seedTicket() {
    const db = makeDb();
    setSetting(db, "tickets_enabled", "1");
    setSetting(db, "tickets_category_id", "cat1");
    const guild = new FakeGuild();
    return { db, guild };
  }

  it("primeiro atendente assume; outro so com autorizacao de admin", async () => {
    const { db, guild } = seedTicket();
    const result = await openTicket(fakeClient(), db, guild as unknown as Guild, user, "suporte");
    const id = result.ticketId!;
    expect(claimTicketAsStaff(db, id, "staff1", false).ok).toBe(true);
    expect(getTicket(db, id)?.claimed_by).toBe("staff1");
    expect(claimTicketAsStaff(db, id, "staff2", false).ok).toBe(false);
    expect(claimTicketAsStaff(db, id, "staff2", true).ok).toBe(true);
    expect(getTicket(db, id)?.claimed_by).toBe("staff2");
  });

  it("encerra com transcript, loga e agenda exclusao; permite reabrir", async () => {
    const { db, guild } = seedTicket();
    setSetting(db, "tickets_log_channel_id", "logs1");
    setSetting(db, "tickets_delete_seconds", "60");
    const channel = guild.ticketChannel;
    channel.messagesList.push(new FakeMessage("10"), new FakeMessage("11"));
    const logChannel = new FakeTicketChannel("logs1");
    const client = fakeClient(new Map([["t1", channel], ["logs1", logChannel]]));

    const result = await openTicket(client, db, guild as unknown as Guild, user, "suporte");
    const id = result.ticketId!;
    const closed = await closeTicket(client, db, id, "staff1", "Resolvido");
    expect(closed.ok).toBe(true);
    expect(closed.messageCount).toBe(2);

    const ticket = getTicket(db, id)!;
    expect(ticket.status).toBe("closed");
    expect(ticket.transcript).toContain("mensagem de teste");
    expect(ticket.delete_at).toBeTruthy();
    expect(logChannel.sent.length).toBeGreaterThanOrEqual(1);
    expect(channel.overwrites.some((o) => o.id === "u1")).toBe(true);

    const reopened = await reopenTicket(client, db, id, "staff1");
    expect(reopened.ok).toBe(true);
    expect(getTicket(db, id)?.status).toBe("open");
    expect(getTicket(db, id)?.delete_at).toBeNull();
  });

  it("nao encerra ticket ja encerrado", async () => {
    const { db, guild } = seedTicket();
    const client = fakeClient(new Map([["t1", guild.ticketChannel]]));
    const result = await openTicket(client, db, guild as unknown as Guild, user, "suporte");
    await closeTicket(client, db, result.ticketId!, "staff1", "ok");
    const again = await closeTicket(client, db, result.ticketId!, "staff1", "ok");
    expect(again.ok).toBe(false);
  });
});

describe("beneficio de Booster", () => {
  function setupBooster() {
    const db = makeDb();
    setSetting(db, "tickets_enabled", "1");
    setSetting(db, "tickets_category_id", "cat1");
    setSetting(db, "tickets_booster_role_id", "booster-role");
    const { variantId } = seedVariant(db, 5000);
    setSetting(db, "tickets_booster_variant_id", String(variantId));
    return { db, variantId };
  }

  it("exige cargo de Booster e impede solicitacao duplicada", async () => {
    const { db } = setupBooster();
    const t = { id: 99 } as never;
    const semCargo = await requestBoosterBenefit(db, new FakeGuild() as unknown as Guild, fakeMember({ roleIds: [] }), t);
    expect(semCargo.ok).toBe(false);
    expect(semCargo.error).toContain("impulsionar");

    const member = fakeMember({ roleIds: ["booster-role"] });
    const first = await requestBoosterBenefit(db, new FakeGuild() as unknown as Guild, member, t);
    expect(first.ok).toBe(true);
    const second = await requestBoosterBenefit(db, new FakeGuild() as unknown as Guild, member, t);
    expect(second.ok).toBe(false);
    expect(second.error).toContain("andamento");
  });

  it("aprovacao entrega key do estoque existente e marca o resgate", async () => {
    const { db, variantId } = setupBooster();
    addKeys(db, variantId, ["BOOST-KEY-1"], "admin");
    const member = fakeMember({ roleIds: ["booster-role"] });
    const req = await requestBoosterBenefit(db, new FakeGuild() as unknown as Guild, member, { id: 1 } as never);
    const result = await approveBoosterBenefit(fakeClient(), db, req.redemptionId!, "staff");
    expect(result.ok).toBe(true);
    const redemption = listBoosterRedemptions(db)[0];
    expect(redemption.status).toBe("delivered");
    expect(redemption.key_id).toBeTruthy();
    expect(countKeys(db, variantId).delivered).toBe(1);
  });

  it("sem estoque nao entrega key fictícia", async () => {
    const { db } = setupBooster();
    const member = fakeMember({ roleIds: ["booster-role"] });
    const req = await requestBoosterBenefit(db, new FakeGuild() as unknown as Guild, member, { id: 1 } as never);
    const result = await approveBoosterBenefit(fakeClient(), db, req.redemptionId!, "staff");
    expect(result.ok).toBe(false);
    expect(result.error).toContain("estoque");
    expect(listBoosterRedemptions(db)[0].status).toBe("failed");
  });

  it("devolve a key ao estoque se a DM falhar", async () => {
    const { db, variantId } = setupBooster();
    addKeys(db, variantId, ["BOOST-KEY-2"], "admin");
    const member = fakeMember({ roleIds: ["booster-role"] });
    const req = await requestBoosterBenefit(db, new FakeGuild() as unknown as Guild, member, { id: 1 } as never);
    const failingClient = {
      users: { fetch: async () => ({ send: async () => { throw new Error("DMs fechadas"); } }) },
      channels: { fetch: async () => null },
    } as unknown as Client;
    const result = await approveBoosterBenefit(failingClient, db, req.redemptionId!, "staff");
    expect(result.ok).toBe(false);
    expect(countKeys(db, variantId).available).toBe(1);
    expect(listBoosterRedemptions(db)[0].status).toBe("failed");
  });
});

describe("mensagem temporaria de ticket aberto", () => {
  it("remove a mensagem apos 30 segundos", async () => {
    vi.useFakeTimers();
    try {
      const interaction = { deleteReply: vi.fn(async () => undefined) };
      scheduleEphemeralDeletion(interaction);
      await vi.advanceTimersByTimeAsync(29_999);
      expect(interaction.deleteReply).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(interaction.deleteReply).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("nao lanca erro quando a mensagem ja nao existe", async () => {
    vi.useFakeTimers();
    try {
      const interaction = {
        deleteReply: vi.fn(async () => {
          throw new Error("Unknown Message");
        }),
      };
      scheduleEphemeralDeletion(interaction);
      await expect(vi.advanceTimersByTimeAsync(30_000)).resolves.toBeDefined();
      expect(interaction.deleteReply).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

