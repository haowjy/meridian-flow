/**
 * Public API for canonical Markdown/MDX codecs. The shared link rules live at
 * `@meridian/markup/links` and the stored-link keys at
 * `@meridian/markup/stored-links`, so neither drags the other (or the codecs) in.
 */

export type * from "./ast.js";
export type { ComponentRegistry, ComponentSpec, EditorSpec, PropSpec } from "./components.js";
export { builtInComponents, documentComponentRegistry } from "./components.js";
export { UNSCOPED_DOCUMENT_LINKS } from "./document-link-scope.js";
export { CodecParseError } from "./error.js";
export {
  inlineContentToMdast,
  invalidJsxFallback,
  parseBlockAst,
  parseBlockChildren,
  parseInlineChildren,
  pmBlockChildrenToMdast,
  proseText,
  rawTextForAst,
  rawTextParagraph,
  stringifyBlock,
} from "./helpers.js";
export { EMPTY_INLINE_COMMENT_PLACEHOLDER } from "./markdown/comment-syntax.js";
export { markdownCodec } from "./markdown/index.js";
export { formatMarkdownLink } from "./markdown/marks/link.js";
export { markdownParser, markdownPlainText, markdownSourceBlocks } from "./markdown-parse.js";
export { mdxCodec } from "./mdx/index.js";
export { presentationTextRange } from "./presentation-source-map.js";
export type {
  BlockCodec,
  BuildOptions,
  CodecParseErrorLocation,
  DocumentLinkScope,
  MarkAttrs,
  MarkCodec,
  MarkdownStreamResult,
  MarkupCodec,
  OccurrenceSpan,
  ParseContext,
  ParsedContent,
  ParsedContentWithBlockRanges,
  ParsedContentWithSpans,
  ParseOptions,
  PMNode,
  PresentationSourceRun,
  SerializeContext,
  SerializedBlock,
  SourceRange,
  SpelledHref,
} from "./types.js";
export { codeFileBlock, verbatimCodec } from "./verbatim.js";
