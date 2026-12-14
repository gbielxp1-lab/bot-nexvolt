export function formatBRL(cents: number): string {
  return (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Nunca exibir a key completa em logs. Mostra apenas os 4 ultimos caracteres. */
export function maskKey(key: string): string {
  const visible = key.slice(-4);
  return `••••••${visible}`;
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** Aceita keys separadas por linha, virgula, ponto e virgula ou espaco. */
export function parseKeyList(input: string): string[] {
  return input
    .split(/[\r\n,;]+|\s{2,}/)
    .map((k) => k.trim())
    .filter((k) => k.length > 0);
}

export function escapeMarkdown(text: string): string {
  return text.replace(/([*_`~|\\])/g, "\\$1");
}
