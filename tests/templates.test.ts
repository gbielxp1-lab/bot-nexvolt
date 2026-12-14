import { describe, expect, it } from "vitest";
import { makeDb } from "./helpers";
import { parseColor, renderTemplate } from "../src/services/template-service";
import { getTemplate, updateTemplate } from "../src/db/repositories/templates";

describe("templates de mensagem", () => {
  it("substitui variaveis conhecidas e preserva desconhecidas", () => {
    const out = renderTemplate("Ola {cliente}, {produto} por {preco}. Key: {key}. {desconhecida}", {
      cliente: "@fulano",
      produto: "Painel A",
      preco: "R$ 19,90",
      key: "ABC-123",
    });
    expect(out).toBe("Ola @fulano, Painel A por R$ 19,90. Key: ABC-123. {desconhecida}");
  });

  it("valida cores hex", () => {
    expect(parseColor("#57F287")).toBe(0x57f287);
    expect(parseColor("5865F2")).toBe(0x5865f2);
    expect(parseColor("invalida")).toBe(0x5865f2);
    expect(parseColor(null)).toBe(0x5865f2);
  });

  it("permite editar e recuperar templates pelo banco", () => {
    const db = makeDb();
    const original = getTemplate(db, "delivery_success");
    expect(original).toBeDefined();
    updateTemplate(db, "delivery_success", { title: "Novo titulo", description: "Sua key: {key}", color: "#FF0000" });
    const updated = getTemplate(db, "delivery_success");
    expect(updated?.title).toBe("Novo titulo");
    expect(updated?.description).toBe("Sua key: {key}");
    expect(updated?.color).toBe("#FF0000");
  });
});
