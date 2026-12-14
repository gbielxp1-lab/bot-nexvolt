import { describe, expect, it } from "vitest";
import type { ModalSubmitInteraction } from "discord.js";
import { makeDb, seedVariant } from "./helpers";
import { handleAdminModal } from "../src/discord/interactions/admin";

function fakeModal(customId: string, fields: Record<string, string>) {
  const replies: any[] = [];
  const interaction = {
    customId,
    user: { id: "admin1" },
    memberPermissions: { has: () => true }, // administrador
    member: null,
    guild: null,
    client: {},
    deferred: false,
    replied: false,
    fields: { getTextInputValue: (name: string) => fields[name] ?? "" },
    reply: async (p: unknown) => {
      replies.push(p);
    },
    editReply: async (p: unknown) => {
      replies.push(p);
    },
    showModal: async () => undefined,
    update: async () => undefined,
  } as unknown as ModalSubmitInteraction;
  return { interaction, replies };
}

/** Valida o limite do Discord: cada linha de componentes tem 1 a 5 itens. */
function expectValidRows(replies: any[]): void {
  expect(replies).toHaveLength(1);
  const rows = replies[0].components ?? [];
  for (const row of rows) {
    const json = row.toJSON();
    expect(json.components.length).toBeGreaterThanOrEqual(1);
    expect(json.components.length).toBeLessThanOrEqual(5);
  }
}

describe("layouts do painel respeitam o limite de botoes do Discord", () => {
  it("tela da duracao (editar preco)", async () => {
    const db = makeDb();
    const { variantId } = seedVariant(db, 1990);
    const { interaction, replies } = fakeModal(`admin:modal:variant-price:${variantId}`, { preco: "19.90" });
    await handleAdminModal(interaction, db);
    expectValidRows(replies);
  });

  it("tela do produto (editar)", async () => {
    const db = makeDb();
    const { productId } = seedVariant(db);
    const { interaction, replies } = fakeModal(`admin:modal:product-edit:${productId}`, {
      nome: "Painel",
      descricao: "desc",
      categoria: "Geral",
      imagem: "",
    });
    await handleAdminModal(interaction, db);
    expectValidRows(replies);
  });
});
