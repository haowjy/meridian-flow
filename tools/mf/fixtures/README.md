# Seed scenarios

Pass a fixture to `./mf seed <fixture.json> --json` on an owned dev stack. Use
`-` in place of a file to read generated fixture JSON from stdin. A seed reuses active Works
with the same name; each run creates new chats.

```sh
node tools/mf/fixtures/grep-scale.mjs | ./mf seed - --json
```

A fixture's `works` are names of Works to create before its docs and chats.
Reference one by name in a doc or thread's `work`; for a Work outside the
fixture, use its handle. Use `threads` for several chats, each with an optional
`draft` boolean and `messages`. Existing fixtures can use one `thread` and top-level
`messages`. Mock messages need a mock dev stack. The result lists Work
handles and draft IDs, document IDs, and thread IDs in fixture order.

| Fixture | State |
|---|---|
| `agent-save-findings.json` | Two invalid Agent files and one model fallback |
| `branched-chat` (built-in scenario: `./mf seed branched-chat --json`) | Branched chat with root siblings, compaction before a mid-chat branch point, a forgotten failed attempt on one path, a fork from a branched source, and a linear control chat |
| `chat-markdown.json` | A reply streaming rich Markdown in small chunks |
| `chat-timing.json` | A chat with a completed reply and a second chat |
| `document-open.json` | 105 chapters with distinct opening text |
| `draft-review.json` | Four pairs of Live and Draft chapters with primed Draft edits |
| `editor-geometry.json` | Wrapped prose, lists, code, tables, a diagram and varied document endings |
| `grep-scale.mjs` | Generates a 450-document search fixture for `./mf seed -` |
| `project-export.json` | Case-only names, linked docs, metadata, two Works and a No Work chat |
| `tree-sidebar.json` | Sibling chapters, nested Manuscript, Knowledge and Scratch, and a blank document |
| `work-with-draft.json` | Pending Draft changes, two chats sharing a Work, another Work, and a No Work chat |

The `mock-*.json` scripts supply replies, not seed fixtures. Use them with
`./mf mock script @tools/mf/fixtures/<file> --match "<message>"` or
`./mf thread send <thread> "<message>" --mock @tools/mf/fixtures/<file>`.

| Mock script | Reply |
|---|---|
| `mock-large.json` | Large reply for scrolling |
| `mock-provider-error.json` | Sticky provider failure |
| `mock-recovery.json` | One provider failure followed by success |
| `mock-samples.json` | Scene, critique, outline and Markdown in order |
| `mock-thinking.json` | Paced thinking and critique |
| `mock-tools.json` | Scratch write, read, list and grep |
| `mock-truncated.json` | Partial reply with length finish reason |
| `mock-write.json` | Document write |
