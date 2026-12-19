import { describe, expect, it } from "vitest";
import { type FileArrival, fileKindOf, TRACKED_TEXT_LIMIT_BYTES } from "./file-kind.js";

function kindOf(
  path: string,
  arrival: FileArrival,
  content: { bytes?: Uint8Array; sizeBytes?: number; mimeType?: string } = {},
) {
  const kind = fileKindOf({ address: { mount: { kind: "space" }, path }, arrival, ...content });
  return kind.ok ? kind.value.kind : kind.error.code;
}

describe("fileKindOf", () => {
  it("reads an upload's head cut mid-character, and a UTF-16 byte-order mark, as text", () => {
    const chapter = new TextEncoder().encode("第一章，雨落在玉阶上。".repeat(1000));
    const head = chapter.subarray(0, 8 * 1024);
    expect(kindOf("ch1.md", "upload", { bytes: head, sizeBytes: chapter.byteLength })).toBe(
      "prose",
    );
    // A whole file that ends mid-character is not text.
    expect(kindOf("ch1.md", "upload", { bytes: head })).toBe("stored");

    const utf16 = Uint8Array.from([0xff, 0xfe, 0x68, 0x00, 0x69, 0x00]);
    expect(kindOf("notes.txt", "upload", { bytes: utf16 })).toBe("prose");
    // A program's text file round-trips byte for byte, which only UTF-8 can.
    expect(kindOf("notes.txt", "program", { bytes: utf16 })).toBe("stored");
  });

  it("never lets a declared MIME type beat a registered text extension", () => {
    expect(kindOf("build.ts", "upload", { mimeType: "video/mp2t" })).toBe("text");
    expect(kindOf("notes.fountain", "upload", { mimeType: "image/png" })).toBe("stored");
  });

  it("decides by location before size, and keeps a package image stored", () => {
    const big = new Uint8Array(TRACKED_TEXT_LIMIT_BYTES + 1).fill(0x61);
    expect(kindOf("AGENTS.md", "program", { bytes: big })).toBe("prose");
    expect(kindOf("notes.md", "program", { bytes: big })).toBe("stored");
    const svg = new TextEncoder().encode("<svg/>");
    expect(kindOf(".mars/skills/style/diagram.svg", "program", { bytes: svg })).toBe("stored");
  });
});
