import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import { hasMarkdownExtension } from "@meridian/contracts/protocol";
import type { NodeKind } from "./record.js";

// Package files already carry their literal filename. Prose authoring still supplies a stem.
// Changing this rule changes replay of stored tree records.
export function shownName(kind: NodeKind, name: string, filetype?: string | null): string {
  const literal =
    filetype === "source" || (filetype === "markdown" && hasMarkdownExtension(name.trim()));
  return normalEntryName(
    kind === "document" && !literal ? "document" : "folder",
    kind === "mount" ? name.replaceAll("#", "＃") : name,
  );
}
