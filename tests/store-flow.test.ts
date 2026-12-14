import { describe, expect, it } from "vitest";
import type { ChatInputCommandInteraction } from "discord.js";
import { makeDb, seedVariant } from "./helpers";
import { handleInteraction } from "../src/discord/interactions/router";
import { addKeys } from "../src/db/repositories/keys";
import { createProduct, createVariant } from "../src/db/repositories/products";

function fakeCommand(name: string, userId = "111") {
  const replies: any[] = [];
  const interaction = {
    isChatInputCommand: () => true,
    isButton: () => false,
    isStringSelectMenu: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,
    commandName: name,
    user: { id: userId, username: "tester" },
    guildId: "g1",
    channelId: "c1",
    deferred: false,
    replied: false,
    options: {
      getString: () => null,
      getChannel: () => null,
      getRole: () => null,
      getInteger: () => null,
      getNumber: () => null,
      getBoolean: () => null,
    },
    reply: async (p: any) => {
      replies.push(p);
    },
    followUp: async (p: any) => {
      replies.push(p);
    },
    editReply: async (p: any) => {
      replies.push(p);
    },
  } as unknown as ChatInputCommandInteraction;
  return { interaction, replies };
}

describe("/loja (handler de interacoes)", () => {
  it("responde em menos de 3 segundos com a loja e os menus", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db);
    addKeys(db, variantId, ["K1"], "admin");

    const { interaction, replies } = fakeCommand("loja");
    const started = Date.now();
    await handleInteraction(interaction, db);
    const elapsed = Date.now() - started;

    expect(elapsed).toBeLessThan(3000);
    expect(replies).toHaveLength(1);
    expect(replies[0].embeds.length).toBeGreaterThan(0);
    expect(replies[0].components.length).toBeGreaterThan(0);
    const serialized = JSON.stringify(replies[0].components.map((row: any) => row.toJSON()));
    expect(serialized).toContain("store:sel:prod");
    expect(serialized).not.toContain("store:sel:cat");
  });

  it("lista diretamente produtos de categorias diferentes", async () => {
    const db = makeDb();
    const a = createProduct(db, { name: "Painel A", category: "Alpha", description: "Otimizacao A" });
    const va = createVariant(db, { productId: a.id, durationLabel: "3 horas", priceCents: 500 });
    addKeys(db, va.id, ["KA"], "admin");
    const b = createProduct(db, { name: "Painel B", category: "Beta", description: "Otimizacao B" });
    createVariant(db, { productId: b.id, durationLabel: "1 mes", priceCents: 2000 });

    const { interaction, replies } = fakeCommand("loja");
    await handleInteraction(interaction, db);
    const payload = replies[0];

    // boas-vindas (primeira interacao) + cabecalho; sem embeds de produto na tela inicial
    expect(payload.embeds).toHaveLength(2);
    const serializedEmbeds = JSON.stringify(payload.embeds.map((e: any) => e.toJSON()));
    expect(serializedEmbeds).not.toContain("Otimizacao A");
    expect(serializedEmbeds).not.toContain("Otimizacao B");
    const select = payload.components[0].toJSON().components[0];
    expect(select.custom_id).toBe("store:sel:prod");
    expect(select.options.map((o: any) => o.value)).toEqual([String(a.id), String(b.id)]);
  });

  it("responde mesmo quando a loja esta vazia", async () => {
    const db = makeDb();
    const { interaction, replies } = fakeCommand("loja");
    await handleInteraction(interaction, db);
    expect(replies).toHaveLength(1);
    expect(replies[0].embeds[0].data.title).toBeDefined();
  });
});

describe("/painel-admin (handler de interacoes)", () => {
  it("nega acesso a quem nao e administrador", async () => {
    const db = makeDb();
    const { interaction, replies } = fakeCommand("painel-admin");
    await handleInteraction(interaction, db);
    expect(replies).toHaveLength(1);
    expect(replies[0].embeds[0].data.title).toContain("Sem permissao");
  });
});
