import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import {
  type DroppedEntry,
  type FetchBudget,
  MAX_PACKAGE_FILE_BYTES,
  PackageFetchError,
} from "../ports/package-fetcher.js";
import { readTar } from "./tar-reader.js";

const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git", "dist", "build"]);
const ARCHIVE_NAME = /\.(zip|tar(\.[a-z0-9]+)?|tgz)$/i;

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

export const isSkippedPackagePath = (segments: readonly string[]) =>
  segments.slice(0, -1).some((segment) => SKIPPED_DIRECTORIES.has(segment)) ||
  ARCHIVE_NAME.test(segments.at(-1) ?? "");

export async function readPackageArchive(
  source: Readable,
  root: readonly string[],
  budget: FetchBudget,
): Promise<{ files: Map<string, Uint8Array>; dropped: DroppedEntry[]; sawFile: boolean }> {
  const files = new Map<string, Uint8Array>();
  const dropped: DroppedEntry[] = [];
  let sawFile = false;
  const seen = new Set<string>();

  await pipeline(
    source,
    async function* countDownload(chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        budget.download(chunk.length);
        yield chunk;
      }
    },
    createGunzip(),
    async function* countExpanded(chunks: AsyncIterable<Buffer>) {
      for await (const chunk of chunks) {
        budget.expanded(chunk.length);
        budget.checkTime();
        yield chunk;
      }
    },
    (chunks: AsyncIterable<Buffer>) =>
      readTar(chunks, async (entry) => {
        budget.entry();
        // Both GitHub and the vendored archives wrap entries in a single directory.
        const [, ...inRepo] = normalizeSegments(entry.name, "An archive entry");
        const key = inRepo.join("/");
        if (entry.type === "directory" || inRepo.length === 0) {
          await entry.skip();
          return;
        }
        if (entry.type !== "link") {
          if (seen.has(key)) {
            throw new PackageFetchError("path-refused", `Two archive entries are ${key}`);
          }
          seen.add(key);
        }
        if (!root.every((segment, index) => inRepo[index] === segment)) {
          await entry.skip();
          return;
        }
        const relative = inRepo.slice(root.length);
        if (relative.length === 0) {
          sawFile ||= entry.type === "file";
          await entry.skip();
          return;
        }
        if (isSkippedPackagePath(relative) || entry.type === "other") {
          await entry.skip();
          return;
        }
        const path = relative.join("/");
        if (entry.type === "link") {
          dropped.push({ path, reason: "link" });
          await entry.skip();
          return;
        }
        if (entry.size > MAX_PACKAGE_FILE_BYTES) {
          dropped.push({ path, reason: "too-large" });
          await entry.skip();
          return;
        }
        files.set(path, await entry.body());
      }),
  );
  return { files, dropped, sawFile };
}
