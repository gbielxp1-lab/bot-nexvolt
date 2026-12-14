import crypto from "node:crypto";

export function nowIso(): string {
  return new Date().toISOString();
}

export function addDaysIso(days: number, from: Date = new Date()): string {
  const d = new Date(from.getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString();
}

export function formatDate(iso: string | Date | null | undefined): string {
  if (!iso) return "-";
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });
}

/** ISO 8601 no fuso de Sao Paulo (UTC-3), formato aceito pelo Mercado Pago. */
export function isoWithSaoPauloOffset(date: Date): string {
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(date);
  return `${parts.replace(" ", "T")}.000-03:00`;
}

export type PeriodKey = "hoje" | "7d" | "30d" | "total";

export function periodRange(period: PeriodKey): { from: Date; to: Date } {
  const to = new Date();
  const from = new Date(to.getTime());
  switch (period) {
    case "hoje":
      from.setHours(0, 0, 0, 0);
      break;
    case "7d":
      from.setUTCDate(from.getUTCDate() - 7);
      break;
    case "30d":
      from.setUTCDate(from.getUTCDate() - 30);
      break;
    case "total":
      return { from: new Date(0), to };
  }
  return { from, to };
}

export function randomPublicId(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = crypto.randomBytes(8);
  let out = "";
  for (const b of bytes) out += alphabet[b % alphabet.length];
  return `PED-${out}`;
}
