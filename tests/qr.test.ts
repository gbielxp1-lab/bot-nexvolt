import { describe, expect, it } from "vitest";
import { generateQrPng } from "../src/utils/qr";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

describe("QR Code Pix", () => {
  it("gera um PNG valido a partir do codigo copia e cola", async () => {
    const pix =
      "00020126360014br.gov.bcb.pix0114+5511999999999520400005303986540510.005802BR5913NEXVOLT Store6009Sao Paulo62070503***6304ABCD";
    const buffer = await generateQrPng(pix);
    expect(buffer.length).toBeGreaterThan(200);
    expect([...buffer.subarray(0, 8)]).toEqual(PNG_SIGNATURE);
  });

  it("gera QR codes diferentes para codigos diferentes", async () => {
    const a = await generateQrPng("pix-a");
    const b = await generateQrPng("pix-b");
    expect(a.equals(b)).toBe(false);
  });
});
