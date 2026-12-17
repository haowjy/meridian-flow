import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { createGunzip, gzip } from "node:zlib";
import { compareUtf8Bytes, sha256Hex } from "../domain/package-tree-digest.js";
import {
  type FetchBudget,
  MAX_PACKAGE_FILE_BYTES,
  PackageFetchError,
} from "../ports/package-fetcher.js";
import type { StoredTreeFile } from "../ports/package-store.js";
import { normalizeSegments } from "./package-archive.js";
import { readTar } from "./tar-reader.js";

const gzipAsync = promisify(gzip);

const BLOCK = 512;
const ZERO_BLOCK = Buffer.alloc(BLOCK);
const END_OF_ARCHIVE = Buffer.alloc(BLOCK * 2);
const MAX_USTAR_NAME_BYTES = 100;
const MAX_OCTAL_SIZE = 0o77777777777;

function writeOctal(target: Buffer, offset: number, length: number, value: number): void {
  const digits = value.toString(8).padStart(length - 1, "0");
  target.write(digits, offset, length - 1, "ascii");
  target[offset + length - 1] = 0;
}

function buildHeader(name: string, size: number, typeFlag: "0" | "x"): Buffer {
  const header = Buffer.alloc(BLOCK);
  header.write(name, 0, Math.min(Buffer.byteLength(name, "ascii"), MAX_USTAR_NAME_BYTES), "ascii");
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, size);
  writeOctal(header, 136, 12, 0);
  header.fill(0x20, 148, 156);
  header[156] = typeFlag.charCodeAt(0);
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  writeOctal(header, 329, 8, 0);
  writeOctal(header, 337, 8, 0);

  let sum = 0;
  for (let i = 0; i < BLOCK; i += 1) sum += header[i] as number;
  header.write(sum.toString(8).padStart(6, "0"), 148, 6, "ascii");
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function paxRecord(key: string, value: string): Buffer {
  const body = Buffer.from(` ${key}=${value}\n`, "utf8");
  let total = body.length + 1;
  for (;;) {
    const next = String(total).length + body.length;
    if (next === total) break;
    total = next;
  }
  return Buffer.concat([Buffer.from(String(total), "utf8"), body]);
}

function padToBlock(length: number): Buffer | null {
  const remainder = length % BLOCK;
  return remainder === 0 ? null : ZERO_BLOCK.subarray(0, BLOCK - remainder);
}

function needsPaxHeader(path: string): boolean {
  const bytes = Buffer.from(path, "utf8");
  if (bytes.length > MAX_USTAR_NAME_BYTES) return true;
  for (const byte of bytes) {
    if (byte >= 0x80 || byte === 0) return true;
  }
  return false;
}

function validatePath(path: string): string {
  const segments = normalizeSegments(path, "A package tree entry");
  if (segments.length === 0) {
    throw new PackageFetchError("path-refused", `Empty package tree path: ${path}`);
  }
  const normalized = segments.join("/");
  if (normalized !== path) {
    throw new PackageFetchError("path-refused", `Non-canonical package tree path: ${path}`);
  }
  return normalized;
}

export async function encodePackageTreeArchive(files: Record<string, Uint8Array>): Promise<Buffer> {
  const entries = Object.entries(files).sort(([a], [b]) => compareUtf8Bytes(a, b));
  if (entries.length === 0) {
    return gzipAsync(END_OF_ARCHIVE);
  }

  const chunks: Buffer[] = [];
  for (const [path, rawBytes] of entries) {
    const validPath = validatePath(path);
    const body = Buffer.from(rawBytes.buffer, rawBytes.byteOffset, rawBytes.byteLength);
    if (body.byteLength > MAX_OCTAL_SIZE) {
      throw new PackageFetchError("upstream", `Archive entry is too large: ${validPath}`);
    }

    if (needsPaxHeader(validPath)) {
      const paxBody = paxRecord("path", validPath);
      chunks.push(buildHeader("PaxHeader", paxBody.byteLength, "x"));
      chunks.push(paxBody);
      const paxPad = padToBlock(paxBody.byteLength);
      if (paxPad) chunks.push(paxPad);
      chunks.push(buildHeader("pax-entry", body.byteLength, "0"));
    } else {
      chunks.push(buildHeader(validPath, body.byteLength, "0"));
    }

    if (body.byteLength > 0) {
      chunks.push(body);
      const bodyPad = padToBlock(body.byteLength);
      if (bodyPad) chunks.push(bodyPad);
    }
  }

  chunks.push(END_OF_ARCHIVE);
  return gzipAsync(Buffer.concat(chunks));
}

export async function decodePackageTreeArchive(
  archive: Uint8Array,
  options: {
    expectedFiles?: readonly StoredTreeFile[];
    budget?: FetchBudget;
  } = {},
): Promise<Record<string, Uint8Array>> {
  const { expectedFiles, budget } = options;
  const files = new Map<string, Uint8Array>();

  await pipeline(
    Readable.from([Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength)]),
    createGunzip(),
    async function* countExpanded(chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        budget?.expanded(chunk.length);
        budget?.checkTime();
        yield chunk;
      }
    },
    (chunks: AsyncIterable<Buffer>) =>
      readTar(chunks, async (entry) => {
        budget?.entry();
        if (entry.type !== "file") {
          throw new PackageFetchError(
            "upstream",
            `Stored archive contains non-file entry (${entry.type}): ${entry.name}`,
          );
        }
        const path = validatePath(entry.name);
        if (files.has(path)) {
          throw new PackageFetchError(
            "path-refused",
            `Stored archive has duplicate entry: ${path}`,
          );
        }
        if (entry.size > MAX_PACKAGE_FILE_BYTES) {
          throw new PackageFetchError(
            "upstream",
            `Stored archive entry exceeds max file size: ${path}`,
          );
        }
        const body = await entry.body();
        if (body.byteLength !== entry.size) {
          throw new PackageFetchError(
            "upstream",
            `Stored archive entry size mismatch for ${path}: expected ${entry.size}, got ${body.byteLength}`,
          );
        }
        files.set(path, body);
      }),
  );

  if (expectedFiles) {
    if (files.size !== expectedFiles.length) {
      throw new PackageFetchError(
        "upstream",
        `Stored archive file count mismatch: expected ${expectedFiles.length}, got ${files.size}`,
      );
    }
    for (const expected of expectedFiles) {
      const actual = files.get(expected.path);
      if (!actual) {
        throw new PackageFetchError("upstream", `Stored archive is missing file: ${expected.path}`);
      }
      if (actual.byteLength !== expected.size) {
        throw new PackageFetchError(
          "upstream",
          `Stored archive file size mismatch for ${expected.path}: expected ${expected.size}, got ${actual.byteLength}`,
        );
      }
      const actualSha256 = sha256Hex(actual);
      if (actualSha256 !== expected.sha256) {
        throw new PackageFetchError(
          "upstream",
          `Stored archive file digest mismatch for ${expected.path}: expected ${expected.sha256}, got ${actualSha256}`,
        );
      }
    }
  }

  return Object.fromEntries(files);
}
