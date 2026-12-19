# Product words

The full [vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md)
lives in the knowledge base. These distinctions help when changing the code:

- A **Space** is a body of work (such as a book); the code and API call it a **Project**. A **Work** groups chats
  and drafts for one task inside a Space (such as "Revise Act 2") and owns Scratch. **Not in a Work** (internal `isNoWork` row) is the locked
  selection for ungrouped chats without a named task (they have no drafts), not a missing database row.
- Two kinds of outside program reach Flow's `/mcp`, split by who owns the chat. A **connected app** (Claude.ai,
  ChatGPT, Cursor, Claude Code as a client; `McpSurface` `"connectedApp"`) owns its conversation and model; Flow
  never runs its **connected-app chat** (`isConnectedAppChat`; stored as metadata key `mcpChangeLog` and `runnerKind: "mcp"`) and only records what it
  did. A **runner** executes a Flow-owned chat's turns with that chat's Agent and tools: Flow's loop, a planned
  **local runner** (a harness such as Claude Code or Codex wrapped on the writer's computer, Flow's chat as its
  screen), or dev-only hosted Claude Code; non-loop runners reach the tools on the **runner path** (`"runner"`,
  per-turn `fmcp1` tokens).
- **Context** is the file-system-like view of everything the writer and model can address (this Space, Personal Space
  for Your files, attached Spaces mounted into this one, Scratch, and Uploads), distinct from **model context** (the
  prompt and turns sent to the model). **Live** is the current shared state of tree placement and document text. A
  **draft** belongs to one Work in its origin Space and can hold tree and text changes across that Space, Personal
  Space (`~/spaces/me/`), and editable attached Spaces—one `drafts` row holding only the changed documents and tree
  edits, not a copy of the project.
- **Apply** brings a draft change into Live. **Discard** drops a draft change: edited text reverts to Live, a
  draft-deleted paragraph comes back (its per-change action button reads **Restore**), and a draft-created document
  moves to Trash with its text. **Undo** takes back an action where it happened; the model's applied draft edit can
  have a draft inverse without changing Live.
- A **press** is a single server command (named for one writer button press) that applies or discards draft changes
  at one of four sizes (paragraph, document, draft, or Work) or takes back one AI reply (`undo-reply`), with one
  Undo.
- A **withdrawal** is a special tree-list delete that removes a document's Live placement (parent, name, and sibling
  order) without creating a Trash entry—for example, when Undo of Apply removes a newly applied document from Live
  and returns it to pending in its draft.
- A **tree list** is the append-only placement history; a **document room** holds Live text or a document fork. Both
  sync as Loro rooms on the wire.
- **Chat**, **thread**, and **conversation** name the same thing in general ("thread" in code, "chat" or
  "conversation" in writer copy). In run-state read paths, **conversation** also means the active branch excluding
  handed-back messages and forgotten failed attempts, as opposed to the full turn **graph**. A **turn** is one
  transcript entry, a **reply** is everything answering one writer request, and a **run** (or **execution**) is one
  hold of the chat's run claim to do work on the thread.
- An **Agent** configures how a chat works—its prompt, model, tools, skills, and permissions; each chat stays bound
  to one compiled revision until the writer swaps it. An **Ask** ends the current execution and releases the run
  claim while the turn waits for the writer's answer; answering starts a new execution (**ask continuation**). To
  **hand back** a queued message is to put its words into the composer again. A **receipt** tells the writer what an
  AI reply edited and can offer Undo.
- A **chat fork** creates a sibling chat keeping the source's Agent, overrides, and history through a cutoff; a
  **document fork** holds a draft document's changes over Live. A **handoff** starts a fresh chat seeded with the
  source's last exchange and `thread_history` instructions to read earlier turns on demand. **Compaction** replaces
  older model context with a summary, without making a new chat.
