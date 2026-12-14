# Comments

The HTTP routes and the model's `comment` tool use the same service. The
[wire contract](../../../../../../packages/contracts/src/comments.ts) uses
UTF-16 offsets within Loro text blocks, counting an inline atom as one
unit. Every markable text run in a selection takes the `comment_<id>` Loro
style (including links, inline code, and overlapping comments). Selecting
text and adding a comment always creates a new comment; replies only come
from the reply action.

A comment collaborator's file grant is read-only. The Space's comment
role authorizes the service to change the comment's document and the
holder's `comment` marks, never to replace holder text. The same rule
applies in Live and Drafts. A comment collaborator can delete only a
comment whose creator ID the service recorded; a YAML author name grants
nothing. For display only, a signed-in writer's ID travels with their name:
`authorUserId` in front matter and an optional ID after the date in the
reply header. Compare IDs, not names: two writers may share a name or have
none. A reply without attribution never inherits the thread creator.

The model's `comment` tool records the chat that made each write. The
opening comment uses `authorThreadId` in front matter. An Agent reply ends
its header with ` · authorThreadId: <uuid>`; the label distinguishes the
chat ID from a writer's bare ID in the same position. Both fields are
optional. The chat ID grants nothing: the card links only to a chat the
writer can open.

`.comments/` is reserved: threads are still stored as documents (so Drafts,
Trash, Undo, and concurrent replies need no comment-specific code), but
only the comment service and the `comment` tool reach them. ContextFS
file tools refuse `.comments` paths and omit them from listings and grep;
links and `@` to comment files resolve to nothing; `.comments/` appears as
a folder on disk only in an export (and import admits `.comments/*.md` back
in).

The Draft ID names the comment view. The holder's tree list can belong to
No Work even when the editor binds a Work fork. Do not send that list's
Work ID as the draft owner.

The Space feed sends a lossy comment-read hint after a comment room saves
or a command changes comment placement. A Draft hint follows catalog
visibility. It carries no thread content; every refetch still reads the
requested view under file policy.

A comment's owning chapter is the target of its **chapter link** (the first
`kind: "link"` occurrence in its first body paragraph, computed by
`firstBodyParagraphLink` in `@meridian/markup/links`), and nothing else.
With no resolvable chapter link, it belongs to no chapter. A chapter paints
a `comment_<id>` mark only for an open comment it owns; any other mark
renders as plain prose. Cutting or copying a commented passage into another
chapter leaves the comment on its original chapter (below the text with its
stored quote once the original mark is gone); the pasted mark in the
destination chapter is unowned and renders as plain prose.

```mermaid
stateDiagram-v2
  NotInText --> Anchored: Chapter carries comment_<id> mark
  Anchored --> NotInText: Marked text deleted from chapter
```

Each passage comment stores a bounded quote (`quote`, `prefix`, `suffix`,
and `quoteLength` when > 400 chars) in front matter. While the mark lives
in the chapter, the editor and `comment read` use the live marked text
(with 1-based line number and line text for Agents); when the mark is gone,
the comment shows below the text with its stored quote. Export refreshes
the stored quote from the live first-range mark; import re-attaches quotes
once at the end of a batch via the strict 3-tier exact matcher. A
whole-chapter comment has no quote.

Delete moves the comment file to Trash and touches nothing in the chapter;
undo-delete restores the Trash entry and touches nothing in the chapter.
Unowned or deleted marks remain unpainted in the text. Every comment
mutation (`add`, `reply`, `setStatus`, `remove`, `undoRemove`)
calls `refresh` (`derive()`) after commit in Live.

Comment lists, and the comments a chapter delete or copy carries, come from one
pipeline (`tree/chapter-links.ts`, shared with notes by kind), so they can't disagree
about which comments a chapter owns. The pipeline asks
`BlockText.chapterLinkSummaries` first. That query leaves out a comment file whose saved
summary is behind its text, missing, or from another extractor, and one the selected Draft
has forked (the freshness rule is in [collab](../../collab/.context/CONTEXT.md)); the
pipeline reads those from their rooms. The saved summary must answer the same owner as
reading the room: it
resolves an `ahead:` chapter link with `documentLinkTargets`' precedence, so a change
to that precedence changes both. The summary is a certified copy of Live, never
authority: every result still passes the view's visibility and `FileAccess` before it is
listed, counted or carried.
