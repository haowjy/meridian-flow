import type { Schema } from "prosemirror-model";
import type { PluggableList } from "unified";

import { createMarkupCodec } from "../codec.js";
import { demoteAutolinks } from "../helpers.js";
import type { BlockCodec, MarkCodec, MarkupPlugin } from "../types.js";
import { frontmatterCodec } from "./blocks/frontmatter.js";
import {
  codeBlockCodec,
  commentBlockCodec,
  hardBreakCodec,
  horizontalRuleCodec,
  imageCodec,
  inlineCommentCodec,
  paragraphCodec,
  referenceCodec,
  tableCodec,
} from "./blocks/index.js";
import { prepareGfmTableHardBreaks } from "./blocks/table.js";
import { remarkMarkdownComments } from "./comment-syntax.js";
import {
  annotationMarkCodecs,
  codeMarkCodec,
  emMarkCodec,
  linkMarkCodec,
  strikeMarkCodec,
  strongMarkCodec,
} from "./marks/index.js";

export const markdownBlockCodecs: readonly BlockCodec[] = [
  frontmatterCodec,
  commentBlockCodec,
  tableCodec,
  paragraphCodec,
  codeBlockCodec,
  imageCodec,
  referenceCodec,
  inlineCommentCodec,
  hardBreakCodec,
  horizontalRuleCodec,
];

export const markdownMarkCodecs: readonly MarkCodec[] = [
  strongMarkCodec,
  emMarkCodec,
  codeMarkCodec,
  linkMarkCodec,
  strikeMarkCodec,
  ...annotationMarkCodecs,
];

export const markdownRequiredBlockNames: readonly string[] = Object.freeze(
  markdownBlockCodecs.map((codec) => codec.name),
);

export function markdown(): MarkupPlugin {
  return {
    blocks: markdownBlockCodecs,
    marks: markdownMarkCodecs,
    remarkPlugins: [remarkMarkdownComments],
    preprocess: prepareGfmTableHardBreaks,
    postParse: demoteAutolinks,
  };
}

export function markdownCodec(options: { schema: Schema; remarkPlugins?: PluggableList }) {
  const { remarkPlugins, ...codecOptions } = options;
  return createMarkupCodec(codecOptions)
    .use(markdown())
    .use({ remarkPlugins })
    .build({ requiredBlockNames: markdownRequiredBlockNames });
}
