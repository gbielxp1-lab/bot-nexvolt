import QRCode from "qrcode";

/** Gera o QR Code (PNG) de um codigo Pix copia e cola. */
export async function generateQrPng(text: string, size = 320): Promise<Buffer> {
  return QRCode.toBuffer(text, { type: "png", width: size, margin: 1 });
}
