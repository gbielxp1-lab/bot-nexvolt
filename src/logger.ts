import { getConfig } from "./config";

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;

function log(level: keyof typeof LEVELS, message: string, extra?: unknown): void {
  let min: number = LEVELS.info;
  try {
    min = LEVELS[getConfig().logLevel];
  } catch {
    // config indisponivel: usa info
  }
  if (LEVELS[level] < min) return;
  const ts = new Date().toISOString();
  const prefix = `[${ts}] [${level.toUpperCase()}]`;
  if (extra !== undefined) {
    console[level === "debug" ? "log" : level](`${prefix} ${message}`, extra);
  } else {
    console[level === "debug" ? "log" : level](`${prefix} ${message}`);
  }
}

export const logger = {
  debug: (m: string, e?: unknown) => log("debug", m, e),
  info: (m: string, e?: unknown) => log("info", m, e),
  warn: (m: string, e?: unknown) => log("warn", m, e),
  error: (m: string, e?: unknown) => log("error", m, e),
};
