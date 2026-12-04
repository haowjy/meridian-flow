# A Work's drafts and the press

Two hand-run probes for a Work's several drafts and the press over them. Run them when
[`adapters/drizzle-work-drafts.ts`](../../adapters/drizzle-work-drafts.ts), [`shared/draft-owner.ts`](../../../../shared/draft-owner.ts), [`adapters/drizzle-press.ts`](../../adapters/drizzle-press.ts), a fork's
save ([`rooms/postgres-document-rooms.ts`](../../rooms/postgres-document-rooms.ts)) or the pending counts change.

## On a scratch database

[`scripts/probe-work-drafts.ts`](../../../../../scripts/probe-work-drafts.ts) runs the production adapters (`createDrizzleWorkDrafts`,
the rooms, the Works boundary, the thread-Works repository) over its own `lfd_probe_*` database
and prints one line per check. No stack.

```sh
pnpm dev:infra   # Postgres
node --import tsx apps/server/scripts/probe-work-drafts.ts
```

| Check | What it shows |
|---|---|
| `setChatDraft` names one of the Work's drafts | The chat's root names it, under the project key |
| Delete draft lists the draft nowhere; a chat on it names the default | `remove` |
| `setChatDraft` does not name a deleted draft | Its update joins only living drafts |
| Its Undo lists the draft again and leaves the chat where it is | `restore` (design decision: chats don't move back) |
| 25 races of `setChatDraft` and Delete draft | Both take the project key first, so no chat ends up naming a deleted draft |
| The purge takes the draft deleted 31 days ago; the racing save settles | The purge and fork save take the same project key. The save runs either before the purge or after it, when it finds no draft to write. |
| The draft, its fork row and its fork's rows are gone; a save for a purged draft writes nothing | The trigger takes the fork's snapshots; a later save finds no draft and writes no row |
| An unshared draft moves with its chat; the move recounts both Works | `carryRootDraft` answers the Works the draft left and joined, and the binding recounts them in its transaction |

## On a running stack

[`press-on-the-stack.sh`](press-on-the-stack.sh) drives the HTTP routes with `./mf` on the mock
model, in a new Work each run. It needs a stack of its own.

```sh
MODEL_PROVIDER=mock pnpm dev
bash apps/server/server/domains/collab/.context/qa/press-on-the-stack.sh
```

| Check | What it shows |
|---|---|
| `PUT /api/threads/:id/draft` names the Work's second draft | A Draft chat writes into the draft it names |
| A draft-created paragraph applied alone lands with its text | `applyBlocks` on a `change` scope whose block only the fork has |
| The second draft counts its pending document; the Work counts both | A fork save that turns its pending flag on recounts the draft's owner (`onForkPendingChanged`) |
| Apply all lands both drafts, leaves no fork pending, the Work's count is 0 | The `work` scope presses each draft in id order |
| Its Undo runs and gives Live its text back; both forks are pending again | The Undo, draft by draft, newest first |
| The Undo over a chat's write runs; the chat's own words stay and the text the press replaced comes back | design §2, "An Undo always runs": the inverse deletes only the press's characters. A chat rewrite that kept letters of the change loses those letters with the change (accepted: holes) |

Not covered here: a tab's typing over a pressed change needs a socket client.

### The turn's restore and the turn Undo

[`turn-restore-on-the-stack.sh`](turn-restore-on-the-stack.sh) runs on the same kind of stack,
in a new Work each run. Writer typing is `./mf doc edit`, which types into one block's text as a tab
does.

```sh
MODEL_PROVIDER=mock LIVE_TEST_MODEL= pnpm dev
bash apps/server/server/domains/collab/.context/qa/turn-restore-on-the-stack.sh
```

| Check | What it shows |
|---|---|
| A: the restore returns the draft to Live's text; nothing waits for review; its Undo brings the turn's text back and the draft is pending again | `restore` on a `turn` scope in one draft, and its `unpress` |
| A: a second restore (a stale tab) and the model's `undo` after the restore take nothing back again; pressing the restore again after its Undo is the Redo, and the Redo's Undo brings the text back once | One ledger of what was taken back (`document_edits`), read inside the press |
| B: after one of the turn's changes was applied, the restore leaves it in Live and takes it out of the draft, which waits for review | The restore carries the fork forward to today's Live first, never writes Live, and takes back every write of the turn |
| C: the card's Undo of a Live turn whose first paragraph the writer retyped answers `reversed`, keeps the writer's words and brings back the text the turn replaced | The turn Undo on design §2's rule: every write goes back |
| D: the model's `undo` of an edit the writer retyped takes it out; the writer's words stay beside the text it replaced | The same rule |
| E: a chat that read in Draft, switched to Live, writes over the writer's Live typing without losing it | The write uses the frozen label snapshot across rooms. When Live can’t check out the draft’s frontier, it merges from stored full-paragraph showings. |
