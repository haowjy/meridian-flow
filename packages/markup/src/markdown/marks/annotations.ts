import type { MarkCodec } from "../../types.js";

const comment: MarkCodec = { name: "comment", parse: () => null };

export const annotationMarkCodecs: readonly MarkCodec[] = [comment];
