import { referenceNode } from "./occurrences";
import type { BuiltMessageDoc, MessageInlineNode, MessageSkill, ReferenceNodeInput } from "./types";

export function buildMessageDoc(input: {
  text: string;
  skills?: readonly MessageSkill[];
  references?: readonly ReferenceNodeInput[];
}): BuiltMessageDoc {
  const content: MessageInlineNode[] = (input.skills ?? []).map((skill) => ({
    type: "composerSkill",
    attrs: skill,
  }));
  input.text.split("\n").forEach((line, index) => {
    if (index) content.push({ type: "hard_break" });
    if (line) content.push({ type: "text", text: line });
  });
  for (const reference of input.references ?? []) content.push(referenceNode(reference));
  return { type: "doc", content: [{ type: "paragraph", content }] };
}
