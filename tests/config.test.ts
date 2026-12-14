import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getConfig, resetConfig } from "../src/config";

const KEYS = [
  "MERCADOPAGO_ACCESS_TOKEN",
  "MERCADOPAGO_PUBLIC_KEY",
  "MERCADOPAGO_SANDBOX",
] as const;
const saved = new Map<string, string | undefined>();

beforeEach(() => {
  for (const key of KEYS) saved.set(key, process.env[key]);
  resetConfig();
});

afterEach(() => {
  for (const key of KEYS) {
    const value = saved.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetConfig();
});

describe("configuracao do Mercado Pago", () => {
  it("le access token, public key e sandbox do ambiente", () => {
    process.env.MERCADOPAGO_ACCESS_TOKEN = "token-de-teste";
    process.env.MERCADOPAGO_PUBLIC_KEY = "public-de-teste";
    process.env.MERCADOPAGO_SANDBOX = "true";
    resetConfig();

    const config = getConfig();
    expect(config.mpAccessToken).toBe("token-de-teste");
    expect(config.mpPublicKey).toBe("public-de-teste");
    expect(config.mpSandbox).toBe(true);
  });

  it("trata variaveis vazias como ausentes", () => {
    process.env.MERCADOPAGO_ACCESS_TOKEN = "   ";
    process.env.MERCADOPAGO_PUBLIC_KEY = "";
    resetConfig();

    const config = getConfig();
    expect(config.mpAccessToken).toBeNull();
    expect(config.mpPublicKey).toBeNull();
  });

  it("sandbox so e true quando configurado", () => {
    process.env.MERCADOPAGO_SANDBOX = "false";
    resetConfig();
    expect(getConfig().mpSandbox).toBe(false);

    process.env.MERCADOPAGO_SANDBOX = "true";
    resetConfig();
    expect(getConfig().mpSandbox).toBe(true);
  });
});
