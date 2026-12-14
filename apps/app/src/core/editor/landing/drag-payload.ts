/** What a drag carries, decided from its types alone (the data is hidden until the drop). */
import type {
  ContextOwner,
  CopyContextEntryView,
  ProjectContextTreeScheme,
} from "@meridian/contracts/protocol";

export const MERIDIAN_ENTRIES_MIME = "application/x-meridian-entries";
export const MERIDIAN_SKILL_MIME = "application/x-meridian-skill";

export type DragPayloadKind = "entries" | "files" | "skill" | "none";

export type EntryRef = { kind: "file" | "folder"; id: string };

export type CopyPlace = {
  scheme: ProjectContextTreeScheme;
  mountAlias?: string;
  owner: ContextOwner;
  path: string;
};

export type ReferenceSubject = {
  ref: EntryRef;
  name: string;
  uri?: string;
  kind: "document" | "folder" | "asset";
  view?: CopyContextEntryView;
  copyFrom?: CopyPlace;
};

export function dragPayloadKind(types: readonly string[]): DragPayloadKind {
  if (types.includes(MERIDIAN_ENTRIES_MIME)) return "entries";
  if (types.includes(MERIDIAN_SKILL_MIME)) return "skill";
  if (types.includes("Files")) return "files";
  return "none";
}
