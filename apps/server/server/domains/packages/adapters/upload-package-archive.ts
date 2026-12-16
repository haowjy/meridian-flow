import { createHash } from "node:crypto";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import { fromBufferPromise, getFileNameLowLevel } from "yauzl";
import { failImport } from "../domain/import/write-import-level.js";
import {
  type DroppedEntry,
  type FetchBudget,
  FetchBudgetError,
  type FetchedTree,
  MAX_PACKAGE_FILE_BYTES,
} from "../ports/package-fetcher.js";
import { isSkippedPackagePath, normalizeSegments } from "./package-archive.js";

export type PackageUpload = {
  name: string;
  bytes: Buffer;
};

export async function readUploadedPackage(
  { name, bytes }: PackageUpload,
  budget: FetchBudget,
): Promise<{ ok: true; tree: FetchedTree } | ReturnType<typeof failImport>> {
  const files = new Map<string, Uint8Array>();
  const dropped: DroppedEntry[] = [];
  const seen = new Set<string>();
  try {
    budget.download(bytes.length);
    // Keep entry decoding local so a refused path does not hide the rest of the package.
    const zip = await fromBufferPromise(bytes, { decodeStrings: false, lazyEntries: true });
    try {
      for await (const entry of zip.eachEntry()) {
        budget.entry();
        budget.checkTime();
        const raw = getFileNameLowLevel(
          entry.generalPurposeBitFlag,
          entry.fileNameRaw,
          entry.extraFields,
          true,
        );
        let parts: string[];
        try {
          if (/^[a-z]:|\\/i.test(raw)) throw new Error("Not a relative archive path");
          parts = normalizeSegments(raw, "An archive entry");
          if (parts.some((part) => normalEntryName("folder", part) !== part))
            throw new Error("Not a stable package path");
        } catch {
          dropped.push({ path: raw, reason: "unstable-path" });
          continue;
        }
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        const path = parts.join("/");
        if (mode === 0o120000) {
          dropped.push({ path, reason: "link" });
          continue;
        }
        if (!path || raw.endsWith("/") || mode === 0o040000 || isSkippedPackagePath(parts))
          continue;
        if (seen.has(path)) return failImport("path-refused", `Two archive entries are ${path}`);
        seen.add(path);
        if (entry.uncompressedSize > MAX_PACKAGE_FILE_BYTES) {
          dropped.push({ path, reason: "too-large" });
          continue;
        }
        if ((mode !== 0 && mode !== 0o100000) || !entry.canDecodeFileData()) {
          dropped.push({ path, reason: "non-text" });
          continue;
        }
        const stream = await zip.openReadStreamPromise(entry);
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of stream as AsyncIterable<Buffer>) {
          budget.expanded(chunk.length);
          budget.checkTime();
          size += chunk.length;
          // The stream validates the declared size too; bound the bytes we retain here.
          if (size > MAX_PACKAGE_FILE_BYTES)
            return failImport("bad-archive", "An archive entry expanded past its declared size.");
          chunks.push(chunk);
        }
        files.set(path, Buffer.concat(chunks, size));
      }
    } finally {
      zip.close();
    }
  } catch (error) {
    if (error instanceof FetchBudgetError) return failImport(error.budget, error.message);
    return failImport("bad-archive", "Couldn't read this ZIP archive.");
  }

  // A download commonly wraps the package in a single directory. A package whose
  // root contains only one conventional item directory is already unwrapped.
  const first = files.keys().next().value?.split("/")[0];
  const prefix =
    first &&
    ![
      "agents",
      "skills",
      "commands",
      "hooks",
      "mcp",
      "plugins",
      ".claude-plugin",
      ".opencode",
      ".codex-plugin",
      ".cursor",
    ].includes(first) &&
    [...files.keys()].every((path) => path.startsWith(`${first}/`))
      ? `${first}/`
      : "";
  return {
    ok: true,
    tree: {
      repo: name.replace(/\.zip$/i, "") || name,
      commit: createHash("sha256").update(bytes).digest("hex"),
      ref: null,
      path: "",
      files: Object.fromEntries(
        [...files].map(([path, contents]) => [path.slice(prefix.length), contents]),
      ),
      dropped: dropped.map((entry) => ({
        ...entry,
        path: entry.path.startsWith(prefix) ? entry.path.slice(prefix.length) : entry.path,
      })),
    },
  };
}
