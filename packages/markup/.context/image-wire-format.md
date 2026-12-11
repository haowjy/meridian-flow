# Image wire format

## Start here

- [wire serialization](../src/codec.ts)
- [escaping](../src/escape.ts)
- [HTML ingress](../src/markdown/html-tag.ts)

## Minimal serialization

Use ordinary image Markdown unless `width` needs an HTML `<img>` tag (standard
Markdown has no width syntax, and keeping unresized pictures in Markdown preserves
portable wire format); clearing `width` returns to Markdown.

## Recognized ingress forms

A tag carrying anything the package would not write back the same way (an unknown
attribute, a percentage or fractional width, an expression attribute) parses as nothing and
stays the inert text it already was.

## Raw HTML entity boundary

Raw HTML image attributes are entity-decoded exactly once (including inside raw
HTML tables, which must never re-escape and parse a second time), and MDX JSX
attributes are already decoded by the MDX parser.

Decoding is one pass, not recursive: a value that still looks like `&amp;` afterward is literal
document data, and regression coverage must keep zero, one and two decodes observably different.

## Block placement and MDX ingress

`parseBlockAst` wraps any inline answer in a paragraph because an `html` node
does not say whether a picture is inline or a whole block. MDX ingress must keep
`<img>` unescaped ([`escape.ts`](../src/escape.ts)) and claim `imageCodec` before
the JSX codecs, or resized pictures become literal text or unregistered
`jsx_leaf` components.
