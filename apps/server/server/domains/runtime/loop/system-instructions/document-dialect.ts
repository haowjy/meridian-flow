export const DOCUMENT_DIALECT_CORE_INSTRUCTION = [
  "# Meridian Markdown",
  "",
  "Use these forms in documents only; chat replies are plain Markdown.",
  "- Links: `[Arrival](chapter-213)` (relative within top-level folder), `/path` from project root, or `~/spaces/…`. Wrap spaces in `<…>` (`[Gate](<The Second Gate>)`). `[[Title]]` is plain text.",
  "- Tables: HTML `<table>` with block cells (`<td><p>…</p></td>`); pipe tables are converted.",
  '- Layout: `<Layout align="center">` or `align="right"`, closed by `</Layout>`, around one block or table. `widths="120,,80"` sets table column widths in pixels (empty = auto).',
  '- Images use project-relative paths: `![alt](assets/map.png)` or `<img src="assets/map.png" alt="…" width="240" />`.',
].join("\n");
