import sharp from "sharp";
import { expect, it } from "vitest";
import { makeImagePreview } from "./image-preview.js";

const webp = (bytes: Uint8Array | null) =>
  sharp(bytes ?? new Uint8Array())
    .metadata()
    .then((meta) => meta.format);

it("converts a TIFF to WebP", async () => {
  const tiff = await sharp({
    create: { width: 8, height: 6, channels: 3, background: "#c33" },
  })
    .tiff()
    .toBuffer();
  expect(await webp(await makeImagePreview(tiff))).toBe("webp");
});

it("rejects a truncated file with a safe reason code", async () => {
  const tiff = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#c33" } })
    .tiff()
    .toBuffer();
  await expect(makeImagePreview(tiff.subarray(0, tiff.length - 40))).rejects.toMatchObject({
    reason: "decode_failed",
  });
});
