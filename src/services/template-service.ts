import type { MessageTemplateRow } from "../types";
import { getTemplate } from "../db/repositories/templates";
import { getSetting } from "../db/repositories/settings";
import type { DB } from "../db/index";

export type TemplateVars = Record<string, string | number | null | undefined>;

export function renderTemplate(text: string, vars: TemplateVars): string {
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    if (value === undefined || value === null) return match;
    return String(value);
  });
}

export function parseColor(value: string | null | undefined): number {
  if (!value) return 0x5865f2;
  const hex = value.replace(/^#/, "").trim();
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return 0x5865f2;
  return parseInt(hex, 16);
}

export interface RenderedTemplate {
  key: string;
  title: string | null;
  description: string;
  color: number;
  imageUrl: string | null;
  thumbnailUrl: string | null;
  footer: string | null;
}

export function renderTemplateByKey(db: DB, key: string, vars: TemplateVars): RenderedTemplate {
  const template: MessageTemplateRow | undefined = getTemplate(db, key);
  if (!template) {
    return {
      key,
      title: null,
      description: `Template "${key}" nao encontrado.`,
      color: 0xed4245,
      imageUrl: null,
      thumbnailUrl: null,
      footer: null,
    };
  }
  return {
    key,
    title: template.title ? renderTemplate(template.title, vars) : null,
    description: renderTemplate(template.description, vars),
    color: parseColor(template.color),
    imageUrl: template.image_url ? renderTemplate(template.image_url, vars) : null,
    thumbnailUrl: template.thumbnail_url ? renderTemplate(template.thumbnail_url, vars) : null,
    footer: template.footer ? renderTemplate(template.footer, vars) : null,
  };
}

/** Variaveis padrao disponiveis em todos os templates. */
export function baseVars(db: DB, extra: TemplateVars = {}): TemplateVars {
  return {
    loja: getSetting(db, "store_name") ?? "Minha Loja",
    moeda: getSetting(db, "currency") ?? "BRL",
    data: new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" }),
    ...extra,
  };
}

export function buttonLabel(db: DB, key: string, fallback: string): string {
  const v = getSetting(db, key);
  return v && v.trim().length > 0 ? v : fallback;
}
