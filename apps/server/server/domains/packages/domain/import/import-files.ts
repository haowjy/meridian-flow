import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import { MAX_PACKAGE_FILE_BYTES } from "../../ports/package-fetcher.js";
import { isPackagePath } from "../compile-package.js";
import { type Inspection, MANIFEST_PATH, MARS_VERSION, type Prepared } from "../mars.js";
import { IMPORT_RECORD_PATH } from "./import-record.js";

type ImportFileInput = {
  tree: Record<string, Uint8Array>;
  inspection: Pick<Inspection, "items">;
  normalized?: Prepared;
  selection?: readonly string[];
};

// Bump when buildImportFiles changes which files it stores: Update re-translates an
// import whose translator differs, even at an unchanged commit.
export const IMPORT_TRANSLATOR = `${MARS_VERSION}+flow-1`;

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const ROOT_LICENSE_FILE = /^(?:LICENSE|COPYING|NOTICE)[^/]*$/i;

export function buildImportFiles({ tree, inspection, normalized, selection }: ImportFileInput) {
  const requested = selection === undefined ? undefined : new Set(selection);
  const items = new Map(
    inspection.items
      .filter((item) => Object.hasOwn(tree, item.source_path))
      .map((item) => [item.source_path, item]),
  );
  const selected = (source: string) =>
    items.get(source)?.kind !== "command" && (requested === undefined || requested.has(source));
  const keepOnlySelected = [...items.values()].some((item) => item.kind !== "command");
  const roots = new Map(
    [...items.values()].flatMap((item) =>
      item.skill_root === undefined ? [] : [[item.skill_root, item.source_path] as const],
    ),
  );
  const ownerOf = (path: string): string | undefined => {
    if (items.has(path)) return path;
    for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1)) {
      const owner = roots.get(path.slice(0, end));
      if (owner !== undefined) return owner;
    }
    return roots.get("");
  };

  const dropped: { path: string; reason: "non-text" | "too-large" | "unstable-path" }[] = [];
  const usablePath = (path: string, source: string) => {
    if (
      isPackagePath(path) &&
      path.split("/").every((segment) => normalEntryName("folder", segment) === segment)
    ) {
      return true;
    }
    dropped.push({ path: source, reason: "unstable-path" });
    return false;
  };
  const textOf = (path: string, bytes: Uint8Array): string | undefined => {
    if (bytes.length > MAX_PACKAGE_FILE_BYTES) {
      dropped.push({ path, reason: "too-large" });
      return;
    }
    if (!bytes.includes(0)) {
      try {
        return utf8.decode(bytes);
      } catch {
        // Not UTF-8.
      }
    }
    dropped.push({ path, reason: "non-text" });
  };

  const files = new Map<string, string>();
  const occupied = new Set([IMPORT_RECORD_PATH]);
  const directories = new Set<string>();
  const put = (path: string, text: string) => {
    files.set(path, text);
    occupied.add(path);
    for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1)) {
      directories.add(path.slice(0, end));
    }
  };
  const blockedAt = (path: string) => {
    for (let end = path.indexOf("/"); end !== -1; end = path.indexOf("/", end + 1)) {
      if (occupied.has(path.slice(0, end))) return end;
    }
    return occupied.has(path) || directories.has(path) ? path.length : -1;
  };
  const renamedDirectories = new Map<string, string>();
  const putNumbered = (path: string, text: string, source: string) => {
    const end = blockedAt(path);
    const blocked = path.slice(0, end);
    const isDirectory = end < path.length;
    const dot = blocked.lastIndexOf(".");
    const split = !isDirectory && dot > blocked.lastIndexOf("/") + 1 ? dot : end;
    let renamed = isDirectory ? renamedDirectories.get(blocked) : undefined;
    if (renamed === undefined) {
      let n = 2;
      do {
        renamed = `${blocked.slice(0, split)}-${n++}${blocked.slice(split)}`;
      } while (blockedAt(renamed) !== -1);
      if (isDirectory) renamedDirectories.set(blocked, renamed);
    }
    const destination = renamed + path.slice(end);
    if (usablePath(destination, source)) put(destination, text);
  };

  const replaced = new Set<string>();
  const relocated = new Map<string, string>();
  const manifest = normalized?.manifest;
  const translations = (normalized?.definitions ?? []).filter(
    (file) => items.has(file.source_path) && selected(file.source_path),
  );
  for (const file of [...(manifest ? [manifest] : []), ...translations]) {
    const source = file.source_path;
    if (source !== undefined) {
      replaced.add(source);
      if (tree[source].length > MAX_PACKAGE_FILE_BYTES) {
        dropped.push({ path: source, reason: "too-large" });
        continue;
      }
    }
    const text = textOf(source ?? file.output_path, file.normalized_bytes);
    if (text !== undefined && usablePath(file.output_path, source ?? file.output_path)) {
      put(file.output_path, text);
    }
  }
  for (const file of translations) {
    if (file.kind === "skill") {
      relocated.set(file.source_path, file.output_path.slice(0, file.output_path.lastIndexOf("/")));
    }
  }

  const moved: { path: string; text: string; source: string }[] = [];
  const raw: typeof moved = [];
  for (const source of Object.keys(tree).sort()) {
    const owner = ownerOf(source);
    if (replaced.has(source)) continue;
    if (
      owner !== undefined
        ? !selected(owner)
        : keepOnlySelected && source !== MANIFEST_PATH && !ROOT_LICENSE_FILE.test(source)
    )
      continue;
    const text = textOf(source, tree[source]);
    if (text === undefined) continue;
    const root = owner === undefined ? undefined : items.get(owner)?.skill_root;
    const destination = owner === undefined ? undefined : relocated.get(owner);
    if (root !== undefined && destination !== undefined && root !== destination) {
      const path = `${destination}/${root ? source.slice(root.length + 1) : source}`;
      if (usablePath(path, source)) moved.push({ path, text, source });
    } else if (usablePath(source, source)) {
      raw.push({ path: source, text, source });
    }
  }

  const displaced: typeof raw = [];
  for (const entry of [...moved, ...raw]) {
    if (blockedAt(entry.path) === -1) put(entry.path, entry.text);
    else displaced.push(entry);
  }
  for (const { path, text, source } of displaced) putNumbered(path, text, source);

  return {
    files: Object.fromEntries(files),
    dropped,
    missingSelections: [...(requested ?? [])].filter((path) => !Object.hasOwn(tree, path)).sort(),
  };
}
