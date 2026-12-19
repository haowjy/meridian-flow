import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import type { NodeKind } from "./record.js";

// Every name is normalized the same way; a document's extension is part of its name. Replay of
// stored records is unchanged by this: the writer has always stored this function's output, and
// every stored document name was already a fixed point of the old rule that stripped prose
// suffixes, which the shared normalization leaves alone. Changing this rule again changes replay.
export function shownName(kind: NodeKind, name: string): string {
  return normalEntryName(kind === "mount" ? name.replaceAll("#", "＃") : name);
}
