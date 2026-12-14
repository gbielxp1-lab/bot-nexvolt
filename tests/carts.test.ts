import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChannelType, PermissionFlagsBits, type Client, type Guild, type User } from "discord.js";
import { makeDb, seedVariant } from "./helpers";
import { setSetting } from "../src/db/repositories/settings";
import { createCart, getCartById, countCarts, setCartOrder } from "../src/db/repositories/carts";
import {
  buildCartOverwrites,
  cartChannelName,
  closeCartForOrder,
  closeCartManually,
  ensureCartForOrder,
  runCartMaintenance,
} from "../src/services/cart-service";
import { createOrder, getOrderByPublicId, markOrderDelivered, markOrderPaid } from "../src/db/repositories/orders";

// ---------------------------- fakes ----------------------------

class FakeChannel {
  deleted = false;
  constructor(
    public id: string,
    public name: string,
    public type: number,
    private onDelete?: (id: string) => void,
  ) {}
  async delete(): Promise<void> {
    this.deleted = true;
    this.onDelete?.(this.id);
  }
}

class FakeGuild {
  id = "g1";
  roles = { everyone: { id: "everyone" } };
  members = { me: { permissions: { has: () => true } } };
  createCalls: Array<Record<string, unknown>> = [];
  channelsCache = new Map<string, FakeChannel>();
  channels = {
    cache: this.channelsCache,
    create: async (opts: Record<string, unknown>) => {
      this.createCalls.push(opts);
      const channel = new FakeChannel(`c${this.createCalls.length}`, String(opts.name), ChannelType.GuildText, (id) =>
        this.channelsCache.delete(id),
      );
      this.channelsCache.set(channel.id, channel);
      return channel;
    },
    fetch: async (id: string) => this.channelsCache.get(id) ?? null,
  };
  constructor() {
    this.channelsCache.set("cat1", new FakeChannel("cat1", "Carrinhos", ChannelType.GuildCategory));
  }
}

function fakeClient(guild: FakeGuild): Client {
  return {
    user: { id: "bot" },
    channels: { fetch: async (id: string) => guild.channelsCache.get(id) ?? null },
  } as unknown as Client;
}

const user = { id: "u1", username: "Fulano Ção", tag: "Fulano#0001" } as User;

function setup() {
  const db = makeDb();
  setSetting(db, "carts_enabled", "1");
  setSetting(db, "carts_category_id", "cat1");
  setSetting(db, "carts_auto_delete", "1");
  setSetting(db, "carts_delete_seconds", "10");
  const guild = new FakeGuild();
  const client = fakeClient(guild);
  return { db, guild, client };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-09T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

// ---------------------------- testes ----------------------------

describe("permissoes do carrinho", () => {
  it("nega @everyone e libera somente dono, bot e equipe autorizada", () => {
    const overwrites = buildCartOverwrites({
      everyoneId: "everyone",
      userId: "u1",
      botId: "bot",
      adminRoleIds: ["staff", "staff2"],
      ownerUserIds: ["owner1", "u1"],
    });
    const byId = new Map(overwrites.map((o) => [String(o.id), o]));
    const everyone = byId.get("everyone") as { deny?: unknown };
    expect(everyone.deny).toContain(PermissionFlagsBits.ViewChannel);

    const owner = byId.get("u1") as { allow?: unknown };
    expect(owner.allow).toContain(PermissionFlagsBits.ViewChannel);
    const bot = byId.get("bot") as { allow?: unknown };
    expect(bot.allow).toContain(PermissionFlagsBits.ManageChannels);
    expect(byId.has("staff")).toBe(true);
    expect(byId.has("staff2")).toBe(true);
    // sem duplicar o mesmo id
    expect(overwrites.filter((o) => String(o.id) === "u1")).toHaveLength(1);
  });

  it("gera nome de canal organizado e sanitizado", () => {
    expect(cartChannelName("Fulano Ção")).toBe("🛒・carrinho-fulano-cao");
    expect(cartChannelName("  ")).toBe("🛒・carrinho-cliente");
    expect(cartChannelName("a".repeat(200)).length).toBeLessThanOrEqual(100);
  });
});

describe("criacao de carrinhos", () => {
  it("cria um canal privado na categoria configurada", async () => {
    const { db, guild, client } = setup();
    const { variantId } = seedVariant(db);
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });

    const result = await ensureCartForOrder(client, db, guild as unknown as Guild, user, order.id);
    expect(result.ok).toBe(true);
    expect(result.reused).toBe(false);
    expect(guild.createCalls).toHaveLength(1);
    expect(guild.createCalls[0].parent).toBe("cat1");
    expect(String(guild.createCalls[0].name)).toContain("carrinho");
    expect(countCarts(db).open).toBe(1);
  });

  it("reutiliza o carrinho existente em vez de criar outro", async () => {
    const { db, guild, client } = setup();
    const { variantId } = seedVariant(db);
    const o1 = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });
    const o2 = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });

    const first = await ensureCartForOrder(client, db, guild as unknown as Guild, user, o1.id);
    const second = await ensureCartForOrder(client, db, guild as unknown as Guild, user, o2.id);
    expect(second.ok).toBe(true);
    expect(second.reused).toBe(true);
    expect(second.channelId).toBe(first.channelId);
    expect(guild.createCalls).toHaveLength(1);
  });

  it("nao cria dois carrinhos com cliques simultaneos", async () => {
    const { db, guild, client } = setup();
    const { variantId } = seedVariant(db);
    const o1 = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });
    const o2 = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });
    const [a, b] = await Promise.all([
      ensureCartForOrder(client, db, guild as unknown as Guild, user, o1.id),
      ensureCartForOrder(client, db, guild as unknown as Guild, user, o2.id),
    ]);
    expect([a, b].filter((r) => r.ok)).toHaveLength(1);
    expect(guild.createCalls).toHaveLength(1);
  });

  it("recria quando o canal antigo foi apagado manualmente", async () => {
    const { db, guild, client } = setup();
    const { variantId } = seedVariant(db);
    const o1 = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });
    const first = await ensureCartForOrder(client, db, guild as unknown as Guild, user, o1.id);
    guild.channelsCache.delete(first.channelId!);

    const o2 = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });
    const second = await ensureCartForOrder(client, db, guild as unknown as Guild, user, o2.id);
    expect(second.ok).toBe(true);
    expect(second.reused).toBe(false);
    expect(guild.createCalls).toHaveLength(2);
  });
});

describe("ciclo de vida e exclusao", () => {
  async function cartWithOrder(status: "paid" | "delivered") {
    const { db, guild, client } = setup();
    const { variantId } = seedVariant(db);
    const order = createOrder(db, { userId: "u1", variantId, quantity: 1, unitPriceCents: 100 });
    const channel = new FakeChannel("c1", "carrinho", ChannelType.GuildText, (id) => guild.channelsCache.delete(id));
    guild.channelsCache.set("c1", channel);
    const cart = createCart(db, "g1", "c1", "u1");
    setCartOrder(db, cart.id, order.id);
    if (status === "paid") markOrderPaid(db, order.id);
    else markOrderDelivered(db, order.id);
    return { db, guild, client, order, cart, channel };
  }

  it("agenda exclusao apos entrega e apaga o canal vencido, mantendo o pedido", async () => {
    const { db, guild, client, order, cart, channel } = await cartWithOrder("delivered");
    closeCartForOrder(db, order.id, "completed");
    const closed = getCartById(db, cart.id);
    expect(closed?.delete_at).toBeTruthy();
    // 10 segundos apos o encerramento
    expect(new Date(closed!.delete_at!).getTime() - Date.now()).toBe(10_000);

    // forca vencimento
    db.exec(`UPDATE carts SET delete_at = '2000-01-01T00:00:00.000Z' WHERE id = ${cart.id}`);
    const result = await runCartMaintenance(client, db);
    expect(result.deleted).toBe(1);
    expect(channel.deleted).toBe(true);
    expect(getCartById(db, cart.id)?.deleted_at).toBeTruthy();
    // o pedido continua salvo
    expect(getOrderByPublicId(db, order.public_id)).toBeDefined();
  });

  it("nao exclui carrinho com pagamento/entrega em andamento", async () => {
    const { db, client, cart, channel } = await cartWithOrder("paid");
    db.exec(`UPDATE carts SET status = 'closed', delete_at = '2000-01-01T00:00:00.000Z' WHERE id = ${cart.id}`);
    const result = await runCartMaintenance(client, db);
    expect(result.deleted).toBe(0);
    expect(channel.deleted).toBe(false);
  });

  it("permite encerramento manual por administrador", async () => {
    const { db, client, cart, channel } = await cartWithOrder("paid");
    const ok = await closeCartManually(client, db, cart.id);
    expect(ok).toBe(true);
    expect(channel.deleted).toBe(true);
    expect(getCartById(db, cart.id)?.deleted_at).toBeTruthy();
  });
});
