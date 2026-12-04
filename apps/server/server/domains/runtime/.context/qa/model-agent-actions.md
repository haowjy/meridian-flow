# Model changes while a reply is running

With two Works, delay a mocked `work` switch to `w2` until the first reply already owns its context. Repeat with a write-mode change followed by a document write in the same reply: the write uses the running reply's room; only the next reply switches mode and the writer's Work default doesn't follow the model.

Use a recipient in a different lineage with no earlier assistant turn. Script `thread_message` in background mode: the delivered text identifies the sender, and the reply stays in the recipient. Repeat the mutation tools with a saved read-only Agent and verify the chat's Work, queued controls and Work default do not change.
