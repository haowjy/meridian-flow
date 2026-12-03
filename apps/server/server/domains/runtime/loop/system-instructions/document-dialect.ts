export const DOCUMENT_DIALECT_CORE_INSTRUCTION = [
  "# Meridian Markdown",
  "",
  "Documents are Markdown with a few Meridian forms. You will see them when you read a document; write them the same way, in documents only. Your replies to the user are plain Markdown.",
  "- `[Arrival](chapter-213)` links another document: a path relative to this one within its top-level folder, a path from the project root starting with `/` (`/kb/characters/lin-feng` or `/.meridian/works/w3/scratch/plan`) to reach another folder, or `~/spaces/me/…` for the user's Personal Space and `~/spaces/<alias>/…` for an attached Space; wrap a destination with spaces in `<…>`, as in `[Gate](<The Second Gate>)`. `[[Chapter 213]]` is plain text.",
  "- Tables are HTML `<table>`, with block content in each cell (`<td><p>…</p></td>`). Pipe tables are accepted and converted.",
  '- `<Layout align="center">` or `align="right"`, closed by `</Layout>`, aligns one paragraph, heading or table. On a table, `widths="120,,80"` sets column widths in pixels; an empty slot stays automatic.',
  '- Images use project-relative asset paths: `![Realm map](assets/realm-map.png)`, or `<img src="assets/realm-map.png" alt="Realm map" width="240" />` for a fixed width.',
].join("\n");
