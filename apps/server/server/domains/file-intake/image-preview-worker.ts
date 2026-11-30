import { parentPort } from "node:worker_threads";
// @ts-expect-error heic-decode ships no type declarations
import decodeHeic from "heic-decode";
import sharp from "sharp";
import type { PreviewJob, PreviewReply } from "./image-preview.js";

const PREVIEW_QUALITY = 85;
const MAX_INPUT_PIXELS = 50_000_000;

class TooLarge extends Error {}

async function toPipeline(mime: string, bytes: Uint8Array): Promise<ReturnType<typeof sharp>> {
  if (mime.startsWith("image/heic") || mime.startsWith("image/heif")) {
    const images = await decodeHeic.all({ buffer: bytes });
    try {
      const [first] = images;
      if (first.width * first.height > MAX_INPUT_PIXELS) throw new TooLarge();
      const { data, width, height } = await first.decode();
      return sharp(data, { raw: { width, height, channels: 4 } });
    } finally {
      images.dispose();
    }
  }
  return sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).rotate();
}

async function convert({
  mime,
  bytes,
  maxDimension,
  onlyIfLarger,
}: PreviewJob): Promise<PreviewReply> {
  try {
    if (onlyIfLarger) {
      const { width = 0, height = 0 } = await sharp(bytes, {
        limitInputPixels: MAX_INPUT_PIXELS,
      }).metadata();
      if (Math.max(width, height) <= maxDimension) return { preview: null };
    }
    const pipeline = await toPipeline(mime, bytes);
    const preview = await pipeline
      .resize({
        width: maxDimension,
        height: maxDimension,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: PREVIEW_QUALITY })
      .toBuffer();
    return { preview };
  } catch (error) {
    const tooLarge =
      error instanceof TooLarge ||
      /pixel limit/i.test(String((error as Error | undefined)?.message));
    return { reason: tooLarge ? "too_large" : "decode_failed" };
  }
}

parentPort?.on("message", async ({ id, input }: { id: number; input: PreviewJob }) => {
  parentPort?.postMessage({ id, reply: await convert(input) });
});
