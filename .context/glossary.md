# Product words

The full [vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md)
lives in the knowledge base. These distinctions help when changing the code:

- A **Space** is a body of work; the code and API call it a **Project**. A **Work** groups chats and drafts for a
  task, and owns Scratch. **No Work** is the locked selection for chats
  without a named task, not a missing database row.
- **Context** is the file-system-like view of what the writer and model can
  address. **Live** is the shared version. A **draft** can hold tree and text
  changes across Spaces; it is not another copy of the project.
- **Apply** brings a draft change into Live. **Discard** removes it from
  review. **Undo** takes back an action where it happened; the model's
  applied draft edit can have a draft inverse without changing Live.
- A **press** is a server command that applies or discards draft changes, or takes back one reply.
- A **withdrawal** removes a placement without a Trash entry; Undo of Apply returns the create to Draft.
- A **tree list** is the append-only placement history; a **document room** holds Live text or a draft fork. Both sync as rooms on the wire.
- **Chat**, **thread**, and **conversation** name the same thing. A **turn**
  is one transcript entry, a **reply** is everything answering one writer
  request, and a **run** is one server claim to do work on the thread.
- An **Agent** is the model-facing profile. An **Ask** suspends the run while
  the writer answers. To **hand back** a queued message is to put its words
  into the composer again. A **receipt** tells the writer what their reply
  edited and can offer Undo.
- A chat **fork** keeps history through a point; a document **fork** holds a draft
  document’s changes over Live. A **handoff** starts a new chat
  from a brief. **Compaction** replaces older model context with a summary,
  without making a new chat.
