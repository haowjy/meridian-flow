import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decodePackageTreeArchive,
  encodePackageTreeArchive,
} from "../adapters/package-tree-archive.js";
import { PackageFetchError } from "../ports/package-fetcher.js";
import { buildTreeManifest } from "./package-tree-digest.js";

const enc = (text: string) => Buffer.from(text, "utf8");

describe("package-tree-digest and archive", () => {
  it("computes a fixed 64-hex digest in UTF-8 byte order matching canonical JSON", () => {
    // "\uFF01.md" (UTF-8: ef bc 81, UTF-16: 0xff01) sorts before "🚀.md" (UTF-8: f0 9f 9a 80, UTF-16: 0xd83d 0xde80)
    // in UTF-8 byte order, whereas UTF-16 code-unit comparison reverses them.
    const files = {
      "🚀.md": enc("non-bmp"),
      "mars.toml": enc('name = "demo"\n'),
      "\uFF01.md": enc("fullwidth"),
    };
    const dropped = [{ path: "links/ref", reason: "link" as const }];

    const manifest = buildTreeManifest({ files, dropped });

    const canonicalJson = JSON.stringify({
      v: 1,
      files: [
        [
          "mars.toml",
          createHash("sha256").update(files["mars.toml"]).digest("hex"),
          files["mars.toml"].byteLength,
        ],
        [
          "\uFF01.md",
          createHash("sha256").update(files["\uFF01.md"]).digest("hex"),
          files["\uFF01.md"].byteLength,
        ],
        [
          "🚀.md",
          createHash("sha256").update(files["🚀.md"]).digest("hex"),
          files["🚀.md"].byteLength,
        ],
      ],
      dropped: [["links/ref", "link"]],
    });
    const expectedDigest = createHash("sha256").update(canonicalJson).digest("hex");

    expect(manifest.digest).toBe(
      "74526a9aa4517f4df2f95a25e5565cccd08faa0787184fde1944a21e14563e53",
    );
    expect(manifest.digest).toBe(expectedDigest);
    expect(manifest.files.map((f) => f.path)).toEqual(["mars.toml", "\uFF01.md", "🚀.md"]);
  });

  it("round-trips files including paths over 100 UTF-8 bytes and an empty tree", async () => {
    const longPath = `skills/${"nested-".repeat(16)}long/SKILL.md`;
    expect(Buffer.byteLength(longPath, "utf8")).toBeGreaterThan(100);

    const files = {
      "mars.toml": enc('name = "demo"\n'),
      "🚀.md": enc("non-bmp"),
      [longPath]: enc("# Long path skill\n"),
    };
    const manifest = buildTreeManifest({ files, dropped: [] });
    const archive = await encodePackageTreeArchive(files);
    const decoded = await decodePackageTreeArchive(archive, { expectedFiles: manifest.files });

    expect(Object.keys(decoded).sort()).toEqual(Object.keys(files).sort());
    for (const [path, bytes] of Object.entries(files)) {
      expect(Buffer.from(decoded[path] as Uint8Array).equals(bytes)).toBe(true);
    }

    const emptyArchive = await encodePackageTreeArchive({});
    const emptyDecoded = await decodePackageTreeArchive(emptyArchive, { expectedFiles: [] });
    expect(emptyDecoded).toEqual({});
  });

  it("produces identical .tar.gz bytes when encoding the same tree twice", async () => {
    const files = {
      "b.txt": enc("second"),
      "a.txt": enc("first"),
    };

    const first = await encodePackageTreeArchive(files);
    const second = await encodePackageTreeArchive(files);

    expect(first.equals(second)).toBe(true);
  });

  it("rejects on decode when a file's bytes changed at the same size", async () => {
    const originalManifest = buildTreeManifest({
      files: { "a.txt": enc("hello") },
      dropped: [],
    });
    const tamperedArchive = await encodePackageTreeArchive({
      "a.txt": enc("jello"),
    });

    await expect(
      decodePackageTreeArchive(tamperedArchive, { expectedFiles: originalManifest.files }),
    ).rejects.toThrowError(PackageFetchError);
  });
});
