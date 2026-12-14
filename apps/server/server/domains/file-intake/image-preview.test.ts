import sharp from "sharp";
import { expect, it } from "vitest";
import {
  createInMemoryObjectStore,
  createObjectStorageUrl,
  previewObjectKey,
} from "../storage/index.js";
import { type ImagePreviewFailureReason, saveImagePreview } from "./image-preview.js";

it("converts a TIFF to WebP", async () => {
  const tiff = await sharp({
    create: { width: 8, height: 6, channels: 3, background: "#c33" },
  })
    .tiff()
    .toBuffer();
  const objectStore = createInMemoryObjectStore();
  const key = "projects/p/documents/d/file";
  await objectStore.put(key, tiff, "image/tiff");
  const result = await saveImagePreview({
    objectStore,
    storageUrl: createObjectStorageUrl(key),
    bytes: tiff,
  });
  expect(result).toMatchObject({
    hasPreview: true,
    dimensions: { width: 8, height: 6 },
    previewDimensions: { width: 8, height: 6 },
  });
  const stored = await objectStore.get(previewObjectKey(key));
  expect(stored.ok).toBe(true);
  if (stored.ok) {
    expect((await sharp(stored.value.bytes).metadata()).format).toBe("webp");
  }
});

it("rejects a truncated file with a safe reason code", async () => {
  const tiff = await sharp({ create: { width: 8, height: 6, channels: 3, background: "#c33" } })
    .tiff()
    .toBuffer();
  const objectStore = createInMemoryObjectStore();
  const key = "projects/p/documents/d/file";
  const truncated = tiff.subarray(0, tiff.length - 40);
  await objectStore.put(key, truncated, "image/tiff");
  const reasons: ImagePreviewFailureReason[] = [];
  const result = await saveImagePreview({
    objectStore,
    storageUrl: createObjectStorageUrl(key),
    bytes: truncated,
    onFailure: (reason) => reasons.push(reason),
  });
  expect(result.hasPreview).toBe(false);
  expect(reasons).toEqual(["decode_failed"]);
});
