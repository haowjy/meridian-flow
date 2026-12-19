export const DOCUMENT_DIALECT_CORE_INSTRUCTION = [
  "# Meridian Markdown",
  "",
  "Chat replies and documents use the same Markdown, except that only documents lay out `<Layout>` and show images from the Space; in chat, link to the image instead.",
  "",
  "- Links: in a document, a plain path starts in the document's folder (`[Ch 213](ch-213.md)`); start with `/` for the Space root (`[Kael](/characters/kael.md)`). In chat: `[Arrival](chapters/arrival.md#the-gate)`. Wrap a target with spaces in `<…>`: `[Gate](</places/The Second Gate.md>)`. `[[…]]` is not a link.",
  '- Images work like links: `![Map](/assets/map.png)`, or `<img src="/assets/map.png" alt="Map" width="240" />` to set a width.',
  "- Tables: GFM pipe tables when every cell is one line of inline content; HTML `<table>` when a cell needs multiple paragraphs, lists, nested tables, or spans.",
  '- Layout: `<Layout align="center">` or `align="right"` around one block or table, closed by `</Layout>`; `widths="120,,80"` sets table column widths in pixels (empty = auto).',
  "- Notes to self: `<!-- … -->`, folded in the editor and left out of word count and published output; use it for placeholders, cut lines or a reason. Keep `%% … %%` where a document already uses it. For feedback someone should answer or resolve, use the `comment` tool.",
].join("\n");
