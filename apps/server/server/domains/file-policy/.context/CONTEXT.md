# domains/file-policy — file access decisions

Every route, tool, live room, and write seam asks this domain before touching
document state. The rules are in [file policy][file-policy] and [agent
permission][agent-permission].

## Policy

A Space member's role caps file access: read and comment can read, edit and
owner can write. Home belongs to its account. Private chat uploads, lineage
Scratch and lineage drafts are visible only to the chat creator; a shared
chat's files are read-only for other members. A Space role never grants access
to another account's Home.

The file policy returns denial reasons, not messages. An agent that can't edit
answers `permission_denied` with a reason such as `agent_read_only`, `uploads_read_only` or `mount_read_only`; the
[file-access tool helper](../../../lib/model-tools/file-access.ts) names what the agent
can do instead. A `read` chain cannot edit any file, including Scratch.
The built-in Critic, Continuity-checker and Reader-sim deny editing in
their tool rules; the other built-ins can edit.

A room join for an archived or deleted Work or a frozen chat is read-only.
That restriction lives at admission (`closedOwnerWhy`), not in the file grant.
An arrived HTTP or model write still needs the person's grant, the agent chain
and the destination's AI access. The model command reads owner fate under the
project key; it keeps writes to a closed Work's Scratch, including writes from
a different chat, and puts drafted content in the chat's draft instead of Live
when its owner closes.

## AI access

`placeAccess(facts)` is what a place does with an AI write: `auto-apply`, `ask` or `deny`. It takes
the nearest stored setting on the file's *live* folder chain (`FileFacts.aiAccessSettings`, nearest
first, never from a draft's view, or a draft move of a file out of a `deny` folder escapes it), defaulting to `auto-apply`. `ask` on a source that can't
have mode `draftable` reads as `deny`, since landing it live would skip the review it asks for.

- **Destination.** `Principal.agent` always has `draftOwner` and `writeMode`. A write goes to the
  chat's draft (its fork of the document) when the chat's mode is draft or the place asks, and the
  mount is draftable; otherwise live.
  `destinationFor` decides it per document from facts; `sourceDestination` takes the mount mode
  for creates and tree views. Everything that has a document (revisions,
  reads, lists) reads the destination from its decision or grant, never from the chat's mode. A stored per-folder setting needs creates to ask per path, and `placementFor`
  (context) must change before then.
- **Facts follow the destination.** An auto-apply chat loads live facts. Only a place whose
  destination is a draft loads the draft's view, `draftOwner` lifecycle (`loadFor`,
  `loadListFor` in `file-access.ts`), and a document only the draft holds is found there. Once live facts say draft, the draft's
  facts are the answer, null included: a document the draft dropped is `not_found`. In Draft mode
  a Your files write uses the same draft as a Space write, on the acting account's own
  list. Reading or writing a fork requires access to both the draft's origin and the document.
  A draft grant never crosses into another account's Your files.
- **Deny.** A `deny` place caps an agent at `read` with `ai_access_denied`, a `permission_denied`
  refusal that no retry or re-read helps. A person never meets it. Production
  doesn't fill `aiAccessSettings` yet, so no model tool
  currently returns this reason.
- **Mount modes.** Space is `draftable` (including its `.agents/` and Unfiled folders).
  Your files is `draftable`, Scratch is `edit` (always Live), and Uploads is `read`.
  An attachment is `draftable` only in edit mode and with edit access in both Spaces. Existing
  draft data remains readable after the attachment changes or goes away. The path's grant checks access
  to the consuming Space and to the target Space, using the current mount alias.
  The read cap applies to the writer and the model. Confirmation takes both
  Space write keys and checks the same mount node before changing anything.
  Each Agent
  in the chain caps access at its own permission; folder names do not enter this decision. Changes to agents and skills do not take effect until Save.
- **Not built yet.** Stored settings (written only by the writer's tree command, never a model tool);
  a rule for another Work's Scratch; a setting that changes
  between authorize and confirm (`confirmEdit` re-checks the level at the grant's destination, not the
  destination: that waits for the executor's rerun of a failed effect).

**Confirm the grant where the write will land.** Confirmation reloads the
document or container facts, grants and the agent chain under the write keys.
A move that committed before the command can change the decision; no move can
change those facts between confirmation and commit. A missing document or a
denied level still answers `not_found` or the denial.

A draft move can present a Scratch document at a Space path, or the reverse. The
adapter takes the mount and Scratch owner from the content's source until Apply, so a
proposed move does not change where the model's text edits land or who can make them.
Folder ancestry still comes from the requested tree view.

The decision also carries `command`: whether the person may run Apply, Un-Apply,
Discard, Undo of a Discard or Copy there. It uses the same grants and agent terms
as `level` but can act on a document in Trash, where ordinary reads and edits
cannot. Commands that need a lifecycle outcome settle under the write key.

A `restore` target reads through Trash, so an undo by an old path is authorized where the
document actually returns, not at the path it was shown at. A document in no view has no
source and no facts: a restore of one (a purged Work's create) is refused here. A press's
Discard puts the Work's created documents in live's Trash, so they restore as any other.

Facts come from the view's relations (`TreeReader.lineages`): the source and folders the view
places the document in, and `deleted` from live's Trash or the source. `survivingDraft` is a
document live has in Trash that the Work's tree still shows.

## Write seams

The transaction runner takes the project or account write keys first. The write
seam then confirms the bound grants. A new agent write enters through
`modelEdits().write` or a container grant.

A path that can run concurrently must not hold one pooled connection while
acquiring another; the exceptions are tracked in [collab TODO](../../collab/.context/TODO.md).

Measure statement count and peak connection usage with the current fixtures
before narrowing confirmation, adding a cache, or changing lock ownership. A
cache must not hide Work switches or draft-view changes.

[file-policy]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/access.md
[agent-permission]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/access.md#agent-permission-is-separate-from-tools
