import type { MarkCodec } from "../../types.js";

const comment: MarkCodec = { name: "comment", parse: () => null };
const inlineComment: MarkCodec = { name: "inline_comment", parse: () => null };

export const annotationMarkCodecs: readonly MarkCodec[] = [comment, inlineComment];
