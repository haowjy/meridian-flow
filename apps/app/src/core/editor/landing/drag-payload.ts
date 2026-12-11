/** What a drag carries, decided from its types alone (the data is hidden until the drop). */

export const MERIDIAN_ENTRIES_MIME = "application/x-meridian-entries";
export const MERIDIAN_SKILL_MIME = "application/x-meridian-skill";

export type DragPayloadKind = "entries" | "files" | "skill" | "none";

export function dragPayloadKind(types: readonly string[]): DragPayloadKind {
  if (types.includes(MERIDIAN_ENTRIES_MIME)) return "entries";
  if (types.includes(MERIDIAN_SKILL_MIME)) return "skill";
  if (types.includes("Files")) return "files";
  return "none";
}
