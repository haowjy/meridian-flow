# @meridian/markup

## Start here

- [serialization](src/codec.ts)
- [link scope](src/document-link-scope.ts)
- [link occurrences](src/link-occurrences.ts)
- [Markdown parsing](src/markdown-parse.ts)
- [source mapping](src/presentation-source-map.ts)

MDX is the canonical wire format; plain Markdown is an accepted subset.
Keep markup below agent-edit. Use the link subpaths without loading the
codec or schema builder; do not add their exports to the root barrel.

- Every reader-facing serialization needs a real holder scope. Use
  `UNSCOPED_DOCUMENT_LINKS` only for stored-byte comparison or tests.
- Parse syntax, never resolve addresses or assign refs. Do not add a second
  wikilink grammar in a host.
- Keep nesting prefixes and supplied gaps when joining blocks. Pass the
  destination's open context when parsing a replacement in place.

[Codec contracts](.context/CONTEXT.md) · [image wire format](.context/image-wire-format.md)
