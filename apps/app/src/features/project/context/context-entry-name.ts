import { t } from "@lingui/core/macro";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import {
  entryTitle,
  hasMarkdownExtension,
  hasRegisteredExtension,
  proseName,
  splitExtension,
} from "@meridian/contracts/protocol";

/** What a rename needs to know about the entry it renames. */
export type NamedEntry = { name: string; filetype?: string | null };

/** Where a name's stem ends, so a rename field selects it and keeps the extension. */
export function entryNameStemEnd(name: string): number {
  return hasRegisteredExtension(name) ? splitExtension(name).name.length : name.length;
}

/** Where a rename field's initial selection ends: all of a hidden-`.md` chapter title, else its stem. */
export function entryNameSelectionEnd(entry: NamedEntry): number {
  const shown = entryTitle(entry);
  return shown === entry.name ? entryNameStemEnd(shown) : shown.length;
}

/**
 * The name a rename stores: as typed, except that a chapter named `….md` keeps `.md` when the
 * writer leaves it off. A chapter without `.md` (renamed by the model) keeps its whole name.
 */
export function storedDocumentName(typed: string, current?: NamedEntry): string {
  const name = normalEntryName(typed);
  return current?.filetype === "markdown" && hasMarkdownExtension(current.name)
    ? proseName(name)
    : name;
}

export function joinContextEntryPath(parent: string, leaf: string): string {
  const prefix = parent && parent !== "/" ? parent.replace(/\/+$/, "") : "";
  return `${prefix}/${leaf}`;
}

export function parentContextEntryPath(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut <= 0 ? "" : path.slice(0, cut);
}

export type ContextEntryNameSeverity = {
  level: "error" | "warning";
  message: string;
};

export function validateContextEntryName(raw: string): ContextEntryNameSeverity | null {
  const trimmed = raw.trim();
  if (!trimmed || raw === trimmed) return null;
  return { level: "warning", message: t`Invalid name` };
}
