import { describe, expect, it } from "vitest";
import type { Client } from "discord.js";
import { makeDb } from "./helpers";
import {
  createCustomMessage,
  getCustomMessage,
  listCustomMessages,
  updateCustomMessage,
} from "../src/db/repositories/custom-messages";
import {
  buildCustomMessagePayload,
  deleteCustomMessageEverywhere,
  parseButtonsInput,
  publishCustomMessage,
  serializeButtons,
  unpublishCustomMessage,
  updateCustomMessageAndSync,
} from "../src/services/custom-message-service";

class FakeMessage {
  deleted = false;
  edits = 0;
  constructor(
    public id: string,
    public author: { id: string },
  ) {}
  async edit(): Promise<void> {
    this.edits++;
  }
  async delete(): Promise<void> {
    this.deleted = true;
  }
}

class FakeChannel {
  store = new Map<string, FakeMessage>();
  sentPayloads: unknown[] = [];
  private counter = 0;
  messages = {
    fetch: async (id: string) => {
      const message = this.store.get(id);
      if (!message) throw new Error("Unknown Message");
      return message;
    },
  };
  constructor(public id: string) {}
  isTextBased(): boolean {
    return true;
  }
  async send(payload: unknown): Promise<FakeMessage> {
    const message = new FakeMessage(`m${++this.counter}`, { id: "bot" });
    this.store.set(message.id, message);
    this.sentPayloads.push(payload);
    return message;
  }
}

function fakeClient(channels: Map<string, FakeChannel>): Client {
  return {
    user: { id: "bot" },
    channels: { fetch: async (id: string) => channels.get(id) ?? null },
  } as unknown as Client;
}

function setup() {
  const db = makeDb();
  const channels = new Map([
    ["c1", new FakeChannel("c1")],
    ["c2", new FakeChannel("c2")],
  ]);
  const client = fakeClient(channels);
  return { db, client, channels };
}

describe("modelos iniciais de mensagens", () => {
  it("semeia os 6 modelos: Entrada, Informacoes, Termos, Pagamentos, Suporte e Regras", () => {
    const db = makeDb();
    const names = listCustomMessages(db).map((m) => m.name);
    expect(names).toEqual(
      expect.arrayContaining(["Entrada", "Informações", "Termos e condições", "Pagamentos", "Suporte", "Regras"]),
    );
  });

  it("cria, edita e remove mensagens no banco", () => {
    const db = makeDb();
    const row = createCustomMessage(db, { name: "Aviso", title: "Olá", description: "Texto" });
    expect(getCustomMessage(db, row.id)?.title).toBe("Olá");
    updateCustomMessage(db, row.id, { description: "Novo texto", autoSync: true });
    const updated = getCustomMessage(db, row.id)!;
    expect(updated.description).toBe("Novo texto");
    expect(updated.auto_sync).toBe(1);
  });
});

describe("botoes personalizados", () => {
  it("interpreta linhas validas e reporta invalidas", () => {
    const parsed = parseButtonsInput(
      "Abrir loja | loja | 🛍️\nSuporte | https://discord.gg/exemplo | 🎧\nInvalido | nada\nSó rotulo",
    );
    expect(parsed.buttons).toHaveLength(2);
    expect(parsed.buttons[0]).toMatchObject({ label: "Abrir loja", action: "store", emoji: "🛍️" });
    expect(parsed.buttons[1]).toMatchObject({ label: "Suporte", url: "https://discord.gg/exemplo" });
    expect(parsed.invalid).toHaveLength(2);
  });

  it("monta o embed e a linha de botoes", () => {
    const db = makeDb();
    const row = createCustomMessage(db, {
      name: "Com botoes",
      title: "Título",
      description: "Descrição",
      color: "#FF0000",
      buttonsJson: serializeButtons([
        { label: "Loja", action: "store", emoji: "🛍️" },
        { label: "Site", url: "https://example.com" },
      ]),
    });
    const payload = buildCustomMessagePayload(row);
    expect(payload.embeds[0].data.color).toBe(0xff0000);
    const buttons = payload.components[0].toJSON().components;
    expect(buttons).toHaveLength(2);
    expect(buttons[0].custom_id).toBe("custom:open-store");
    expect(buttons[1].url).toBe("https://example.com");
  });
});

describe("publicacao de mensagens", () => {
  it("publica uma vez e depois atualiza no lugar (sem duplicar)", async () => {
    const { db, client, channels } = setup();
    const row = createCustomMessage(db, { name: "Painel", title: "T", description: "D", targetChannelId: "c1" });

    const first = await publishCustomMessage(client, db, row.id);
    expect(first.ok).toBe(true);
    expect(first.action).toBe("created");
    expect(getCustomMessage(db, row.id)?.message_id).toBe("m1");
    expect(channels.get("c1")!.sentPayloads).toHaveLength(1);

    const second = await publishCustomMessage(client, db, row.id);
    expect(second.action).toBe("edited");
    expect(channels.get("c1")!.sentPayloads).toHaveLength(1);
    expect(channels.get("c1")!.store.get("m1")!.edits).toBe(1);
  });

  it("ao trocar de canal, apaga a mensagem antiga e publica no novo", async () => {
    const { db, client, channels } = setup();
    const row = createCustomMessage(db, { name: "Painel", title: "T", description: "D", targetChannelId: "c1" });
    await publishCustomMessage(client, db, row.id);
    updateCustomMessage(db, row.id, { targetChannelId: "c2" });

    const result = await publishCustomMessage(client, db, row.id);
    expect(result.action).toBe("created");
    expect(channels.get("c1")!.store.get("m1")!.deleted).toBe(true);
    expect(channels.get("c2")!.sentPayloads).toHaveLength(1);
    expect(getCustomMessage(db, row.id)?.published_channel_id).toBe("c2");
  });

  it("republica quando a mensagem foi apagada fora do bot", async () => {
    const { db, client, channels } = setup();
    const row = createCustomMessage(db, { name: "Painel", title: "T", description: "D", targetChannelId: "c1" });
    await publishCustomMessage(client, db, row.id);
    channels.get("c1")!.store.delete("m1");

    const result = await publishCustomMessage(client, db, row.id);
    expect(result.action).toBe("created");
    expect(channels.get("c1")!.sentPayloads).toHaveLength(2);
  });

  it("despublica apenas a mensagem rastreada e nunca a de outro autor", async () => {
    const { db, client, channels } = setup();
    const row = createCustomMessage(db, { name: "Painel", title: "T", description: "D", targetChannelId: "c1" });
    await publishCustomMessage(client, db, row.id);

    const message = channels.get("c1")!.store.get("m1")!;
    message.author = { id: "outra-pessoa" };
    const result = await unpublishCustomMessage(client, db, row.id);
    expect(result.deleted).toBe(false);
    expect(message.deleted).toBe(false);
    expect(getCustomMessage(db, row.id)?.message_id).toBeNull();
  });

  it("excluir remove a mensagem publicada e o registro do banco", async () => {
    const { db, client, channels } = setup();
    const row = createCustomMessage(db, { name: "Painel", title: "T", description: "D", targetChannelId: "c1" });
    await publishCustomMessage(client, db, row.id);
    await deleteCustomMessageEverywhere(client, db, row.id);
    expect(getCustomMessage(db, row.id)).toBeUndefined();
    expect(channels.get("c1")!.store.get("m1")!.deleted).toBe(true);
  });

  it("no modo automatico, salvar edicoes atualiza a mensagem publicada", async () => {
    const { db, client, channels } = setup();
    const row = createCustomMessage(db, {
      name: "Painel",
      title: "T",
      description: "D",
      targetChannelId: "c1",
      autoSync: true,
    });
    await publishCustomMessage(client, db, row.id);

    const result = await updateCustomMessageAndSync(client, db, row.id, { description: "Nova descricao" });
    expect(result.publish?.action).toBe("edited");
    expect(channels.get("c1")!.sentPayloads).toHaveLength(1);
    expect(channels.get("c1")!.store.get("m1")!.edits).toBe(1);
  });

  it("no modo manual, salvar nao altera a mensagem publicada", async () => {
    const { db, client, channels } = setup();
    const row = createCustomMessage(db, { name: "Painel", title: "T", description: "D", targetChannelId: "c1" });
    await publishCustomMessage(client, db, row.id);
    const result = await updateCustomMessageAndSync(client, db, row.id, { description: "Nova descricao" });
    expect(result.publish).toBeUndefined();
    expect(channels.get("c1")!.store.get("m1")!.edits).toBe(0);
  });

  it("falha com mensagem clara quando nao ha canal definido", async () => {
    const { db, client } = setup();
    const row = createCustomMessage(db, { name: "Sem canal", title: "T", description: "D" });
    const result = await publishCustomMessage(client, db, row.id);
    expect(result.ok).toBe(false);
    expect(result.error).toContain("canal");
  });
});
