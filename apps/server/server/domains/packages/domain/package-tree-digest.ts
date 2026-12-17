import { createHash } from "node:crypto";
import { PackageFetchError } from "../ports/package-fetcher.js";
import type { StoredDroppedEntry, StoredTreeFile } from "../ports/package-store.js";

export function normalizeSegments(raw: string, what: string): string[] {
  if (raw.startsWith("/") || raw.includes("\0")) {
    throw new PackageFetchError("path-refused", `${what} is not a relative path: ${raw}`);
  }
  const segments: string[] = [];
  for (const segment of raw.split("/")) {
    if (segment === "..") {
      throw new PackageFetchError("path-refused", `${what} leaves its root: ${raw}`);
    }
    if (segment !== "" && segment !== ".") segments.push(segment);
  }
  return segments;
}

type CanonicalTreePayload = {
  v: 1;
  files: Array<[path: string, sha256: string, size: number]>;
  dropped: Array<[path: string, reason: StoredDroppedEntry["reason"]]>;
};

// Matches Rust str::cmp; JS `<` compares UTF-16 code units and orders non-BMP characters differently.
export function compareUtf8Bytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

export function sha256Hex(data: Uint8Array | string): string {
  return createHash("sha256").update(data).digest("hex");
}

function compareDropped(a: StoredDroppedEntry, b: StoredDroppedEntry): number {
  return compareUtf8Bytes(a.path, b.path) || compareUtf8Bytes(a.reason, b.reason);
}

export function computeTreeDigest(
  files: readonly StoredTreeFile[],
  dropped: readonly StoredDroppedEntry[],
): string {
  const sortedFiles = [...files].sort((a, b) => compareUtf8Bytes(a.path, b.path));
  const sortedDropped = [...dropped].sort(compareDropped);
  const payload: CanonicalTreePayload = {
    v: 1,
    files: sortedFiles.map((file) => [file.path, file.sha256, file.size]),
    dropped: sortedDropped.map((entry) => [entry.path, entry.reason]),
  };
  return sha256Hex(JSON.stringify(payload));
}

export function buildTreeManifest(input: {
  files: Record<string, Uint8Array>;
  dropped: readonly StoredDroppedEntry[];
}): {
  digest: string;
  files: StoredTreeFile[];
  dropped: StoredDroppedEntry[];
  fileCount: number;
  totalBytes: number;
} {
  const files: StoredTreeFile[] = Object.entries(input.files)
    .sort(([a], [b]) => compareUtf8Bytes(a, b))
    .map(([path, bytes]) => ({
      path,
      sha256: sha256Hex(bytes),
      size: bytes.byteLength,
    }));

  const dropped: StoredDroppedEntry[] = input.dropped
    .map((entry) => ({ path: entry.path, reason: entry.reason }))
    .sort(compareDropped);

  let totalBytes = 0;
  for (const file of files) totalBytes += file.size;

  return {
    digest: computeTreeDigest(files, dropped),
    files,
    dropped,
    fileCount: files.length,
    totalBytes,
  };
}
