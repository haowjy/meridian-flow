# Seed scenarios

Pass a fixture to `./mf seed <fixture.json> --json` on an owned dev stack. Use
`-` in place of a file to read generated fixture JSON from stdin:

```sh
node tools/mf/fixtures/grep-scale.mjs | ./mf seed - --json
```

A fixture's `works` are names of Works to create before its docs and chats.
Reference one by name in a doc or thread's `work`; for a Work outside the
fixture, use its handle. Use `threads` for several chats, each with an optional
`writeMode` and `messages`. Existing fixtures can use one `thread` and top-level
`messages`. Mock messages need a mock dev stack. The result lists Work
handles and draft IDs, document IDs, and thread IDs in fixture order.

| Fixture | State |
|---|---|
| `agent-save-findings.json` | Two invalid Agent files and one model fallback |
| `chat-markdown.json` | A reply streaming rich Markdown in small chunks |
| `chat-timing.json` | A chat with a completed reply and a second chat |
| `document-open.json` | 105 chapters with distinct opening text |
| `draft-review.json` | Four pairs of Live and Draft chapters with primed Draft edits |
| `editor-geometry.json` | Wrapped prose, lists, code, tables, a diagram and varied document endings |
| `project-export.json` | Case-only names, linked docs, metadata, two Works and a No Work chat |
| `tree-sidebar.json` | Sibling chapters, nested Manuscript, Knowledge and Scratch, and a blank document |
| `work-with-draft.json` | Pending Draft changes, two chats sharing a Work, another Work, and a No Work chat |
