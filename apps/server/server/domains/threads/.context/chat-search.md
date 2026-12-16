# Chat search

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [feed query](../adapters/drizzle/chat-feed-repository.ts)
- [normalization and snippets](../domain/search-text.ts)
- [agent search](../../runtime/spawn/thread-search.ts)

Every chat search box and `thread_search` run one query: the feed query in
[chat-feed-repository](../adapters/drizzle/chat-feed-repository.ts). A chat matches
when its title or a message the writer sees as one matches: the writer's own
(`user`/`writer`) or the AI's reply (`assistant`/`assistant`), not a system kind,
not forgotten, not handed back. Reasoning, tool calls, cards, inbox and helper chats
are left out. A fork's inherited turns live under its source chat, so search finds
the source for them; matches on a branch the writer edited away still count.

- Text is matched on stored columns (`turn_blocks.search_text`,
  `threads.search_title`) normalized once by `searchNormalizedSql`; its JavaScript
  twin is `normalizeSearchText` in [search-text](../domain/search-text.ts). Change
  both together. Query-time normalization costs about 40× a stored scan.
- The query walks the Space's chats newest first and stops at a page. Two things keep
  it a walk: membership is checked once, apart from `threads`, and the message
  `EXISTS` carries `OFFSET 0` so Postgres can't hash every match in the database.
- No text index. `pg_bigm`/`pg_trgm` GIN indexes were measured and left out: the
  planner drove mid-frequency words from them (5 ms to 0.5 s) and chose `pg_bigm` for
  English names. A rare or absent term costs about 2.7 ms per MB of the Space's
  chat text, warm. Document search (#1173) decides indexes for chats and documents
  together; the measurements are in the PR that added this search.
- `match` (turn, snippet, highlight ranges in UTF-16 units) explains a chat found by
  a message whose title doesn't match: the newest matching message, cut from the
  original text by `searchSnippet`, which `thread_history` also uses.
- Each keystroke that reaches the server is a scan of the Space, so every chat search
  box in the app settles typing first (`SettledSearchField`, or `SettledPickerSearch`
  in a picker), and shows `match` as the row's second line with
  [`MatchSnippet`](../../../../../app/src/components/ui/match-snippet.tsx). A title match
  stays one line.
