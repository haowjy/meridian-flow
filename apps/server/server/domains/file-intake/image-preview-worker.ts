// @ts-expect-error heic-decode ships no type declarations
import decodeHeic from "heic-decode";
import sharp from "sharp";
import type { ImageDimensions, PreviewJob, PreviewReply } from "./image-preview.js";
import { isOutOfMemoryError, serveProcessWorker } from "./process-worker.ts";

const PREVIEW_QUALITY = 85;
const MAX_INPUT_PIXELS = 50_000_000;

class TooLarge extends Error {}

function orientedDimensions(
  width: number | undefined,
  height: number | undefined,
  orientation: number | undefined,
): ImageDimensions | undefined {
  if (!width || !height || width <= 0 || height <= 0) return undefined;
  return orientation !== undefined && orientation >= 5
    ? { width: height, height: width }
    : { width, height };
}

async function toPipeline(
  mime: string,
  bytes: Uint8Array,
): Promise<{ pipeline: ReturnType<typeof sharp>; dimensions?: ImageDimensions }> {
  if (mime.startsWith("image/heic") || mime.startsWith("image/heif")) {
    const images = await decodeHeic.all({ buffer: bytes });
    try {
      const [first] = images;
      if (first.width * first.height > MAX_INPUT_PIXELS) throw new TooLarge();
      const { data, width, height } = await first.decode();
      return {
        pipeline: sharp(data, { raw: { width, height, channels: 4 } }),
        dimensions: orientedDimensions(width, height, undefined),
      };
    } finally {
      images.dispose();
    }
  }
  const meta = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
  return {
    pipeline: sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).rotate(),
    dimensions: orientedDimensions(meta.width, meta.height, meta.orientation),
  };
}

async function convert({
  mime,
  bytes,
  maxDimension,
  onlyIfLarger,
}: PreviewJob): Promise<PreviewReply> {
  try {
    if (onlyIfLarger) {
      const meta = await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS }).metadata();
      const dimensions = orientedDimensions(meta.width, meta.height, meta.orientation);
      if (Math.max(meta.width ?? 0, meta.height ?? 0) <= maxDimension)
        return { preview: null, dimensions };
    }
    const { pipeline, dimensions } = await toPipeline(mime, bytes);
    const { data, info } = await pipeline
      .resize({
        width: maxDimension,
        height: maxDimension,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: PREVIEW_QUALITY })
      .toBuffer({ resolveWithObject: true });
    return {
      preview: data,
      dimensions,
      previewDimensions: orientedDimensions(info.width, info.height, undefined),
    };
  } catch (error) {
    const tooLarge =
      error instanceof TooLarge ||
      isOutOfMemoryError(error) ||
      /pixel limit/i.test(String((error as Error | undefined)?.message));
    return { reason: tooLarge ? "too_large" : "decode_failed" };
  }
}

serveProcessWorker<PreviewJob, PreviewReply>(convert);
