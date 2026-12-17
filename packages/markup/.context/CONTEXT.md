# Markup contracts

Terms: [Flow glossary](../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [serialization](../src/codec.ts)
- [link scope](../src/document-link-scope.ts)
- [link occurrences](../src/link-occurrences.ts)
- [Markdown parsing](../src/markdown-parse.ts)
- [source mapping](../src/presentation-source-map.ts)

The codec owns syntax and stable wire spelling. Hosts own identity, access
and storage. A canonical round trip preserves structure and spelling, not
CRDT history, IDs, stored refs, or ephemeral upload tokens. Empty paragraphs
round-trip as an NBSP line, except trailing ones: those are caret lines the
editor adds after a final fence, so they are not file text. Agent-file status
compares serialized text, and a click must not mark a file Changed.

## Presentation source map

Transient ranges are original-source evidence. Decline null or mismatched
ranges; never guess by rendered labels. Offsets separate coalesced text runs
whose source had intervening delimiters. Use the map for static presentation,
not writes or streaming. Enclosing parse spans are a separate contract.

Streaming repair is presentation-only. Reparse the whole candidate; accept a
change to final prose only if all earlier blocks and code nodes stay the same.
Do not carry parser state or document identity between stream updates.

## Internal preset composition

Keep AST positions and fallback slices on the same prepared source, with a
boundary map back to original offsets if a preprocessor changes length.
GFM table hard-break preparation uses micromark code regions, not a separate
fence parser. Markdown autolink demotion is preset-local: demote only a bare
positioned GFM literal, not an explicit link or one lacking usable positions.
The legacy GFM transform invents positionless links from escaped prose;
leave it disabled. Emit resource links in both formats for MDX compatibility.

Capture the product registry in MDX block codec factories. Keep reserved
`Figure` and `Layout` outside product overrides.

## Link scope

Every reader-facing render takes a holder scope. The codec spells identity
but never assigns it, even when a written path resolves to an asset.
Folder refs are Live only and never mint ahead refs; the hint for a draft-only
document isn't identity until registration. A missing catalog row is a
snapshot miss, not proof the target does not exist.

A known upload can spell as an empty source and still record that as evidence.
A model rewrite of that occurrence can then keep the asset after it becomes
addressable. Do not expose internal IDs in the spelling.

## Link occurrences

Occurrence traversal and parse spans must agree on order, including
row-major cells and a maximal link run crossing other marks. Where the parser
can't place an occurrence, its span still encloses it. Serialization doesn't
record what the reader saw; the host does.

## Image wire format

See [image wire format](image-wire-format.md) for the exact-once HTML entity boundary.

## Reserved wire components

- Layout is a wrapper, not a node. Put it inside list or quote prefixes and
  preserve raw HTML table source so wrapping cannot change entity spelling.
  Unstyled content must remain ordinary Markdown.
- A table whose every cell is one line of inline content (header row, body
  rows, no spans, uniform per-column alignment, single plain paragraph per
  cell with no hard breaks) serializes as a
  compact GFM pipe table (`tablePipeAlign: false`); any table that cannot
  fit (headerless, spans, multi-paragraph cells, lists, hard breaks, nested
  tables, or a table nested inside `<meridian-block kind="table">`) stays
  HTML `<table>`. Reason: models re-read tables on every turn and indented
  HTML costs ~4–5× more tokens while adding entity-escape noise. The format
  follows solely from the table's content, so the same table always
  serializes the same way. When an HTML cell cannot express a block in HTML,
  delegate to the ordinary codec with a fresh source context, checking the
  declared kind. A nested table's visible body is authoritative; do not
  duplicate it in a carrier attribute.
- Table widths count grid columns, not child indexes. A zero means unset,
  not malformed. Fractional pixels can result from resizing across spans;
  the wire rounds them.

## Lists and quotes as attributes

Join serialized blocks with their supplied gaps; a blanket blank line turns
tight lists loose. Preserve an empty leading paragraph when it is the only
block that can carry an outer marker. Parsing beside a block uses its opening
context, including marker widths, but a blank input remains an unnested empty
paragraph. A first-block boundary distinguishes adjacent quotes.

## Preprocessed source

Classify raw HTML with CommonMark before MDX escaping. Leave supported
components, images, tables, and canonical breaks active; other HTML stays
inert. Preserve an angle delimiter inside a resource only if the MDX syntax
probe sees the same resource. Use the same void-tag-aware syntax in the probe
and codec; adding stock remark-mdx afterward replaces that behavior.

`<!-- … -->` and `%% … %%` are comments, never raw HTML. Every CommonMark parser
here (the codec, `markdownSourceBlocks`, the MDX ingress probe) uses
`remarkMarkdownComments`, which keeps htmlFlow off lines that open with `<!--`;
a parser without it reads `<!-- TK --> prose` as an HTML block and disagrees
with the codec about block boundaries.

## Hard breaks and emphasis

A soft wrap is a `\n` inside paragraph text, never a `hard_break`, so a file's
own line wrapping round-trips. The editor reads typed text back from its DOM
with whitespace kept in full (`SoftWrapDOMParser` in the app's paragraph
extension); ProseMirror's default turns each `\n` into a hard break.

A trailing hard break needs `<br/>` because CommonMark reads a final backslash
as text. Regroup adjacent break tags from one source line in MDX or a
break-only paragraph won't round-trip.

Trailing spaces and tabs on a line outside code are dropped during
serialization rather than encoded as `&#x20;`: the writer can't see them and
CommonMark drops them, and clipboard copy, saved messages and documents share
one serializer. Leading spaces and tabs are indentation the writer sees (verse,
spaced dialogue), so they stay as `&#x20;` / `&#x9;`: the model reads them,
and an edit lowered against a read that lacked them would delete them.

Adjacent overlapping emphasis runs need distinct delimiters rather than fused
punctuation. Recheck strike edge encoding when `mdast-util-to-markdown`
changes: it follows that package's private attention encoding. Code spans remain the innermost mark; formatting and links wrap them. The
`comment` mark has no Markdown wire spelling (chapters serialize as clean
prose); comment passages live in the `comment_<id>` Loro style and export
refreshes each comment file's front matter quote from it.

## Links

Wiki syntax is literal to ordinary codecs; the scanner is for ingress and the
export codec preserves literal wiki spans. Accepted wire syntax does not authorize a filename.

## Front matter

Only a leading fenced block is front matter. Markdown and MDX leave its YAML
opaque, including malformed YAML. Fence lines use canonical Markdown spelling;
the codec preserves property text, not BOMs or spaces on the fence lines.
A blank body is supplied by the room when needed, not by the codec: tools also
parse front matter on its own when reconstructing a block from a transcript.

## Comment Markdown

A comment's or note's chapter link is the first `kind: "link"` occurrence in its
first body paragraph (`firstBodyParagraphLink` / `firstBodyParagraphLinkIndex`
in `link-occurrences.ts`, shared by the comment and note readers and link-row
derivation). The first body paragraph is the first top-level block after front
matter, comment blocks, leading headings and empty paragraphs, so an Agent's `# Title` or leading
comment above `For [Chapter 1](…)` doesn't hide it; a list, quote or other paragraph there
means no chapter link. `parseCommentMarkdown` strips the opening paragraph from
`body` and `preview` only when it is solely the `On [<label>](<href>):`
wrapper. Passage quotes over 400 UTF-16 chars are bounded to first 200 +
` … ` + last 200 with full length in `quoteLength`.

Replies are separate top-level quotes. A reply's bold author and date must stand in
their own first paragraph; a similar quote nested in prose is not a reply. Use
`parseCommentReplyForAppend` when writing to a room: parsing a standalone quote
does not set the boundary that separates it from a previous or concurrent reply.
Patch a readable YAML mapping in place and leave the
Markdown body untouched; leave an unreadable mapping as written rather than
replacing the writer's fields with defaults.
