import { describe, expect, it } from "vitest";
import { classifyUpload } from "../../file-intake/index.js";

const bytes = new TextEncoder().encode("chapter one");

describe("UploadIntake", () => {
  it("classifies text, images, and designation-only binaries on the server", async () => {
    expect(
      (await classifyUpload({ filename: "notes.unknown", mimeType: "text/plain", bytes })).fileType,
    ).toBe("markdown");
    expect(
      (
        await classifyUpload({
          filename: "cover.png",
          mimeType: "image/png",
          bytes: new Uint8Array([0]),
        })
      ).fileType,
    ).toBe("image");
    expect(
      (
        await classifyUpload({
          filename: "archive.bin",
          mimeType: "application/octet-stream",
          bytes: new Uint8Array([0]),
        })
      ).fileType,
    ).toBe("binary");
  });
});
