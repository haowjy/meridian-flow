# rich-content

## Start here

- [rich rendering](Markdown.tsx)
- [incremental parsing](markdown-parse-session.ts)
- [worker boundary](markdown-stream-service.ts)
- [writer references](reference-occurrences.ts)

`Markdown` renders through `DocumentMarkdown`: the shared markup codec and a React
walker, with no editor instance ([chat transcript][chat-rendering]).

- Static and streaming text use the same block components and one document snapshot
  owner. Don't add a second parser, a blank-line splitter or inferred fence state.
- An open code fence stays code, even at settlement.
- Stored Markdown a writer reads (chat turns, comment bodies) renders through `Markdown`.
  Links follow only where the surface provides `TranscriptLinkNavigationContext`, scoped to
  where those links were written; elsewhere they read as plain text.
- Never import from `features/` here (enforced in `biome.json`). Move shared helpers into
  `core/` or `rich-content/`, or pass feature behavior in through context.

Worker protocol and writer occurrences:
[`.context/CONTEXT.md`](.context/CONTEXT.md).

[chat-rendering]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/chat/transcript.md
