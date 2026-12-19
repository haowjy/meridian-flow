import { withSegmentName } from "./entry-segment.js";
import { filetypeForExtension, storedExtensionMime } from "./filetype.js";

/** Whether a name ends in `.md`, the one prose extension (any case). */
export function hasMarkdownExtension(name: string): boolean {
  return /\.md$/i.test(name);
}

/** The stored name of a new chapter from a typed name: `.md` is added unless the name has it. */
export function proseName(typed: string): string {
  const name = typed.trim();
  return hasMarkdownExtension(name) ? name : `${name}.md`;
}

/**
 * The name a writer sees: a chapter's `.md` is hidden, like Finder. `prose: "unknown"` (a caller
 * that only holds a path) hides it too; only a renamed text or stored file ends in `.md` otherwise.
 */
export function shownTitle(name: string, prose: boolean | "unknown"): string {
  return prose !== false && name.length > 3 && hasMarkdownExtension(name)
    ? name.slice(0, -3)
    : name;
}

/** The name a writer sees for a tree entry: only a chapter (markdown) hides its `.md`. */
export function entryTitle(entry: { name: string; filetype?: string | null }): string {
  return shownTitle(entry.name, entry.filetype === "markdown");
}

/** Whether a name ends in an extension Flow knows (`.md`, `.json`, `.png`): a typed address with one names that file. */
export function hasRegisteredExtension(name: string): boolean {
  const { extension } = splitExtension(name);
  return (
    extension !== "" &&
    (filetypeForExtension(extension) !== null || storedExtensionMime(extension) !== null)
  );
}

/**
 * The leaves an address may mean, in order. A typed address without a registered extension also
 * reaches the chapter it would create (`Chapter 3` → `Chapter 3.md`). A program names files
 * exactly (`exact`), so its `report` never reaches a chapter `report.md`.
 */
export function addressLeaves(leaf: string, exact = false): string[] {
  if (exact) return [leaf];
  const chapter = withSegmentName(leaf, (name) =>
    !name.trim() || hasRegisteredExtension(name) ? name : proseName(name),
  );
  return chapter === leaf ? [leaf] : [leaf, chapter];
}

export function renderFilename(name: string, extension: string): string {
  return extension ? `${name}.${extension}` : name;
}

export function splitExtension(filename: string): { name: string; extension: string } {
  const dot = filename.lastIndexOf(".");
  return dot > 0 && dot < filename.length - 1 && !/\s/.test(filename.slice(dot + 1))
    ? { name: filename.slice(0, dot), extension: filename.slice(dot + 1) }
    : { name: filename, extension: "" };
}

export function entryExtension(entry: {
  kind: "folder" | "document" | "file" | "mount";
  name: string;
}): string {
  return entry.kind === "folder" || entry.kind === "mount"
    ? ""
    : splitExtension(entry.name).extension.toLowerCase();
}

export function numberedName(entry: string, n: number, kind: "file" | "folder"): string {
  if (n === 1) return entry;
  if (kind === "folder") return `${entry} (${n})`;
  const { name, extension } = splitExtension(entry);
  return renderFilename(`${name} (${n})`, extension);
}
