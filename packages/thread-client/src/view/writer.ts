import {
  foldedOccurrenceContent,
  referenceOccurrenceContent,
  skillOccurrenceContent,
  type Turn,
} from "@meridian/contracts/protocol";

export type WriterReferenceOccurrence = (
  | { kind: "document"; documentId: string; unavailable?: true }
  | { kind: "folder"; folderId: string }
) & { from: number; to: number; uri: string };
export type WriterSkillOccurrence = {
  from: number;
  to: number;
  slug: string;
  name: string;
  description: string;
};
export type WriterFoldedOccurrence = {
  summary: string;
  text: string;
};

export type WriterText = {
  text: string;
  references: WriterReferenceOccurrence[];
  skills: WriterSkillOccurrence[];
  folded: WriterFoldedOccurrence[];
};

const cache = new WeakMap<Turn, WriterText>();

export function projectWriterText(turn: Turn): WriterText {
  const cached = cache.get(turn);
  if (cached) return cached;
  let text = "";
  const references: WriterReferenceOccurrence[] = [];
  const skills: WriterSkillOccurrence[] = [];
  const folded: WriterFoldedOccurrence[] = [];
  for (const block of [...turn.blocks].sort((a, b) => a.sequence - b.sequence)) {
    if (block.blockType !== "text") continue;
    const foldedOccurrence = foldedOccurrenceContent(block);
    if (foldedOccurrence) {
      folded.push({ summary: foldedOccurrence.summary, text: foldedOccurrence.text });
      continue;
    }
    const skill = skillOccurrenceContent(block);
    const occurrence = referenceOccurrenceContent(block);
    const chunk = skill?.text ?? occurrence?.text ?? block.textContent ?? "";
    const from = text.length;
    text += chunk;
    if (skill)
      skills.push({
        from,
        to: text.length,
        slug: skill.slug,
        name: skill.name,
        description: skill.description,
      });
    if (occurrence)
      references.push(
        occurrence.kind === "document"
          ? {
              kind: "document",
              from,
              to: text.length,
              documentId: occurrence.documentId,
              uri: occurrence.uri,
              ...(occurrence.unavailable ? { unavailable: true as const } : {}),
            }
          : {
              kind: "folder",
              from,
              to: text.length,
              folderId: occurrence.folderId,
              uri: occurrence.uri,
            },
      );
  }
  const projected = { text, references, skills, folded };
  cache.set(turn, projected);
  return projected;
}

export function writerTurnPreview(turn: Turn): string {
  const projected = projectWriterText(turn);
  return projected.text.trim() || projected.folded.map((folded) => folded.summary).join(" ");
}
