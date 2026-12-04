# Link following contracts

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [follow behavior](../follow-link.ts)
- [resolution](../project-link-resolver.ts)
- [scope](../linkable-scopes.ts)
- [project navigation](../use-link-follower.ts)

[Link meaning](../../../core/editor/links/.context/CONTEXT.md) belongs to the
Editor. This module owns resolving a question and following its answer.

## Resolving

Only a complete local index can answer a missing address. An outside Work,
lineage or Uploads owner asks the server. A server failure doesn't erase a
provisional local answer; a different authoritative identity or Gone does.
Open folders by ID so moves and renames don't strand links. Path matching shares
the server's rule; unique extension omission applies to links, not tree lookup.

An ahead ref can learn a permanent identity only from Live settlement, never
from a draft binding. A settled document is then answered like `doc:<id>`, not
by its old spelling, so reusing the address doesn't retarget it. Only a Live
read teaches settled Gone. New resolution generations drop settlements because
Undo can return the target to its draft. A bound document missing locally can
learn its successor ID; keep the resolved location scoped to this holder. An
original restored from Trash wins over the memo.

A holder supplies its document ID and base URI separately. Don't infer
Work from the base URI or sidebar. Contextual Scratch uses Work or root
lineage, never both; contextual Uploads uses the chat. A relative question with
no base is unasked, not evidence of a missing document.

## Resolution scope

Project, Work, draft, lineage, chat, base, holder, index revision and resolution
epoch define the generation. Re-register to invalidate the answers when any
changes; don't remount the editor or add a second cache key. A pending click
is asked in the new generation. Delay unregister to a microtask so a React
cleanup/registration in one commit never leaves a click with no generation.

The revision reflects content and the tree version, not object identity or
a counter that restarts on remount. A project wake can invalidate answers for
trees the surface hasn't loaded. The batched endpoint bounds one recheck.

## Following

A pending Work can become known without aborting the follow; switching away
from a known Work aborts it. With no scope there is no question to act on.
Abort before opening only: opening in the current pane can unmount the caller
and must still complete. Each newer click owns that surface's outcome; an older
or background follow cannot clear it. Clearing right before opening isn't a
dismissal. A second browser tab isn't a disposition for the live editor.

Create at the missing address, appending necessary folders and the document to
the same local list before opening. Don't change the link: the new document
settles its ahead ref on the server and the new tree invalidates the old answer.
