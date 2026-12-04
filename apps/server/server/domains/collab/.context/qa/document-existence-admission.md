# A removed document takes no model write

Pauses use the dev-only hook controller: start the stack with
`HOOK_PAUSE_AT=<point>` and `HOOK_PAUSE_FILE=<file>`, create the file, and
the operation that reaches the point waits, with its locks, until the file is
deleted ([`shared/test-hook-controller.ts`](../../../../shared/test-hook-controller.ts); points in [`shared/test-hooks.ts`](../../../../shared/test-hooks.ts)).

- Trash a document from another tab and type into the open room. Batches must be acknowledged and present after Restore; a purge closes the room as `document-deleted`.
- Hold a model write at `command.afterLock`; a SQL removal attempting that key waits until the edit commits. Hold instead at `command.beforeClaim`, trash the document, and release: no live row for the edit. Set `users.name` before resuming (dev auth leaves it empty) to verify the receipt names the remover. Repeat with a Draft and No Work chat.
