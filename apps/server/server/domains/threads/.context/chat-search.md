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
- The rule is NFKC, then each code point's *simple* lower case, then White_Space runs
  as one space. It has no context, so JavaScript can repeat it exactly: the default
  `lower()` follows the host's libc and `toLowerCase` the full, contextual mapping
  (`İ`, final sigma), and the two disagreed. `COLLATE pg_c_utf8` pins SQL to Postgres's
  own Unicode tables. Checked over every code point against Postgres 19: they differ
  only on code points Postgres's Unicode version doesn't assign yet.
- Who can read a chat is one rule, `readableChatSql`: a live chat in a live Space the
  writer is a member of now, their own or shared with the Space. The feed and every
  ref lookup (`findReadableByRef`) use it, so removing a member also cuts off their
  running agents.
- The query walks the Space's chats newest first and stops at a page. Two things keep
  it a walk: membership is checked once, apart from `threads`, and the message
  `EXISTS` carries `OFFSET 0` so Postgres can't hash every match in the database.
- No text index. `pg_bigm`/`pg_trgm` GIN indexes were measured and left out: the
  planner drove mid-frequency words from them (5 ms to 0.5 s) and chose `pg_bigm` for
  English names. A rare or absent term costs about 2.7 ms per MB of the Space's
  chat text, warm. Document search (#1173) decides indexes for chats and documents
  together; the measurements are in the PR that added this search.
- `match` (turn, snippet, highlight ranges in UTF-16 units) explains a chat found by
  a message whose title doesn't match (decided in SQL): the newest matching message,
  read as plain text the way chat previews read it (`markdownPlainText`), then cut by
  `searchSnippet`, which `thread_history` also uses on raw text. Only the paragraphs
  holding the query are parsed: parsing runs on the request thread at about 2 ms per KB,
  and one reply can be a chapter. A query that only
  matched markup, such as a link's address, leaves the chat without a `match`.
- Each keystroke that reaches the server is a scan of the Space, so every chat search
  box in the app settles typing first (`SettledSearchField`, or `SettledPickerSearch`
  in a picker), and shows `match` as the row's second line with
  [`MatchSnippet`](../../../../../app/src/components/ui/match-snippet.tsx). A title match
  stays one line.
