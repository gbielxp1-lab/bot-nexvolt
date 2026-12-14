import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ButtonInteraction, StringSelectMenuInteraction } from "discord.js";
import { makeDb, seedVariant } from "./helpers";
import { handleStoreComponent } from "../src/discord/interactions/store";
import { addKeys } from "../src/db/repositories/keys";

vi.mock("../src/services/order-service", () => ({
  startCheckout: vi.fn(async () => ({
    order: { id: 1, public_id: "PED-TEST" },
    pix: {},
  })),
}));

vi.mock("../src/services/cart-service", () => ({
  ensureCartForOrder: vi.fn(async () => ({ ok: true, channelId: "canal-carrinho", reused: false })),
  postCartCheckout: vi.fn(async () => true),
}));

function fakeSelect(customId: string, values: string[], opts: { editFails?: boolean } = {}) {
  const calls = { reply: [] as unknown[], update: [] as unknown[], edited: [] as unknown[] };
  const interaction = {
    customId,
    values,
    message: {
      flags: { has: () => true }, // mensagem efemera (temporaria)
      edit: async (p: unknown) => {
        if (opts.editFails) throw new Error("Missing Permissions");
        calls.edited.push(p);
      },
    },
    user: { id: "u1", username: "tester" },
    isStringSelectMenu: () => true,
    isButton: () => false,
    reply: async (p: unknown) => {
      calls.reply.push(p);
    },
    update: async (p: unknown) => {
      calls.update.push(p);
    },
  } as unknown as StringSelectMenuInteraction;
  return { interaction, calls };
}

function fakeButton(customId: string) {
  const calls = {
    update: [] as unknown[],
    editReply: [] as unknown[],
    reply: [] as unknown[],
    deleted: false,
  };
  const interaction = {
    customId,
    message: { flags: { has: () => true } },
    user: { id: "u1", username: "tester" },
    guildId: "g1",
    channelId: "c1",
    guild: {},
    client: {},
    isButton: () => true,
    isStringSelectMenu: () => false,
    update: async (p: unknown) => {
      calls.update.push(p);
    },
    editReply: async (p: unknown) => {
      calls.editReply.push(p);
    },
    reply: async (p: unknown) => {
      calls.reply.push(p);
    },
    deleteReply: async () => {
      calls.deleted = true;
    },
  } as unknown as ButtonInteraction;
  return { interaction, calls };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("limpeza das mensagens temporarias da loja", () => {
  it("ao escolher o produto a partir do catalogo, responde em nova mensagem (catalogo intacto)", async () => {
    const db = makeDb();
    const { productId } = seedVariant(db);
    const { interaction, calls } = fakeSelect("store:sel:prod", [String(productId)]);
    await handleStoreComponent(interaction, db);
    expect(calls.reply).toHaveLength(1);
    expect(calls.update).toHaveLength(0);
    // o menu do catalogo e re-renderizado para voltar ao placeholder
    expect(calls.edited).toHaveLength(1);
    const serialized = JSON.stringify(calls.edited[0]);
    expect(serialized).toContain("store:sel:prod");
    expect(serialized).toContain("Selecione um produto");
  });

  it("se o reset do menu do catalogo falhar, a compra continua normalmente", async () => {
    const db = makeDb();
    const { productId } = seedVariant(db);
    const { interaction, calls } = fakeSelect("store:sel:prod", [String(productId)], { editFails: true });
    await expect(handleStoreComponent(interaction, db)).resolves.toBeUndefined();
    expect(calls.reply).toHaveLength(1);
  });

  it("ao escolher a duracao, reaproveita a mensagem temporaria em vez de criar outra", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db);
    const { interaction, calls } = fakeSelect("store:sel:variant", [String(variantId)]);
    await handleStoreComponent(interaction, db);
    expect(calls.update).toHaveLength(1);
    expect(calls.reply).toHaveLength(0);
  });

  it("voltar ao catalogo apaga a mensagem temporaria", async () => {
    const db = makeDb();
    const { interaction, calls } = fakeButton("store:btn:back:home");
    await handleStoreComponent(interaction, db);
    expect(calls.deleted).toBe(true);
  });

  it("ao criar o carrinho, o aviso e apagado apos 5 segundos", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    addKeys(db, variantId, ["KEY-1"], "admin");

    const { interaction, calls } = fakeButton(`store:btn:buy:${variantId}`);
    await handleStoreComponent(interaction, db);

    // mensagem de selecao reaproveitada como "criando carrinho"
    expect(calls.update).toHaveLength(1);
    const notice = calls.editReply[0] as { embeds?: Array<{ data?: { title?: string } }> };
    expect(notice.embeds?.[0]?.data?.title).toBe("🛒 Carrinho privado");
    expect(calls.deleted).toBe(false);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(calls.deleted).toBe(true);
  });
});
