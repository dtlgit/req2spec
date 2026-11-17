import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { AnalysisError, sha256 } from "@req2spec/analysis-core";

export const IMAGE_PARSER_VERSION = "image-1";
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const MAX_IMAGE_TOTAL_BYTES = 24 * 1024 * 1024;
export const MAX_IMAGES = 8;
export const MIN_IMAGE_EDGE = 320;

export type ImageFormat = "png" | "jpeg" | "webp";
export interface ImageSource {
  ref: string;
  file: string;
  format: ImageFormat;
  bytes: number;
  width: number;
  height: number;
  sourcePath: string;
}

function size(buffer: Buffer): { format: ImageFormat; width: number; height: number } | undefined {
  if (buffer.length > 24 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    if (buffer.subarray(12, 16).toString("ascii") !== "IHDR") return undefined;
    return { format: "png", width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if (buffer.length > 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) { offset++; continue; }
      const marker = buffer[offset + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
      if (marker === 0xd9 || marker === 0xda) return undefined;
      const length = buffer.readUInt16BE(offset + 2);
      if (length < 2) return undefined;
      // SOF0..SOF15 carry frame dimensions; DHT/JPG/DAC are not frame headers.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { format: "jpeg", height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      }
      offset += 2 + length;
    }
    return undefined;
  }
  if (buffer.length > 30 && buffer.subarray(0, 4).toString("ascii") === "RIFF" && buffer.subarray(8, 12).toString("ascii") === "WEBP") {
    const chunk = buffer.subarray(12, 16).toString("ascii");
    if (chunk === "VP8X") {
      return { format: "webp", width: buffer.readUIntLE(24, 3) + 1, height: buffer.readUIntLE(27, 3) + 1 };
    }
    if (chunk === "VP8 ") {
      const start = 12 + 8;
      if (buffer[23] !== 0x9d || buffer[24] !== 0x01 || buffer[25] !== 0x2a) return undefined;
      return { format: "webp", width: buffer.readUInt16LE(start) & 0x3fff, height: buffer.readUInt16LE(start + 2) & 0x3fff };
    }
    if (chunk === "VP8L") {
      if (buffer[20] !== 0x2f) return undefined;
      const bits = buffer.readUInt32LE(21);
      return { format: "webp", width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  return undefined;
}

export async function readImageSource(file: string): Promise<ImageSource> {
  const extension = path.extname(file).toLowerCase();
  if (![".png", ".jpg", ".jpeg", ".webp"].includes(extension)) {
    throw new AnalysisError("UNSUPPORTED_INPUT", "Requirement images must be PNG, JPEG or WebP; SVG and GIF are rejected");
  }
  const notFound = () => new AnalysisError("INPUT_NOT_FOUND", "Requirement image does not exist or is not readable");
  let info;
  try { info = await stat(file); } catch { throw notFound(); }
  if (!info.isFile()) throw new AnalysisError("UNSUPPORTED_INPUT", "Requirement image must be a regular file");
  if (info.size > MAX_IMAGE_BYTES) throw new AnalysisError("INPUT_TOO_LARGE", "A requirement image exceeds the 8 MiB limit");
  let buffer: Buffer;
  try { buffer = await readFile(file); } catch { throw notFound(); }
  const parsed = size(buffer);
  if (!parsed) throw new AnalysisError("UNSUPPORTED_INPUT", "Image header is not a readable PNG, JPEG or WebP; registration never guesses content");
  return {
    ref: sha256(`image:${buffer.length}:${buffer.toString("base64")}`),
    file: path.basename(file), format: parsed.format, bytes: buffer.length,
    width: parsed.width, height: parsed.height, sourcePath: path.resolve(file),
  };
}
