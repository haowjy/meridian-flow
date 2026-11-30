# Copy in the tree

Named risks: a refused Copy the writer never sees, a copy that sends a
document without the edits the device holds, a copy that takes the wrong name, and a drop or
Move… that stopped working because Copy joined them. This recipe drives the browser with
`agent-browser`. The server command has its own recipe, [The server Copy command](../../../../../../../server/server/domains/context/.context/qa/copy-server.md).

## Setup

1. Start an owned stack (`MODEL_PROVIDER=mock pnpm dev` for steps that seed a draft) and find
   its origins with `pnpm dev:urls`. Sign in with the dev user.
2. Seed with `./mf doc put --text`: `manuscript://Book/Act 1/Chapter 1`, `manuscript://Book/Act 1/Prologue`,
   `manuscript://Book/Act 2/Chapter 2`, `manuscript://Book/Notes/Ideas`,
   `kb://characters/Hero`, `user://Templates/Style guide`. Create a Work with
   `./mf api POST /api/projects/<id>/works --data "{\"commandId\":\"$(cat /proc/sys/kernel/random/uuid)\",\"name\":\"w\",\"goal\":\"g\"}"` and seed
   `scratch://Scene notes` with `--work w1`.
3. Drag with `agent-browser mouse move/down/up` in several moves; a native drag needs
   pointer events between press and release. The Files rail's User panel is short and
   scrolls: scroll a target into view before dragging to it.

## Steps

1. **The menu.** Drag `Chapter 2` onto User › `Templates`. The hint reads "Move to
   Templates…"; on release a menu at the pointer offers Move to Templates, Copy to
   Templates and Cancel.
2. **Copy.** Choose Copy. The copy is listed in `Templates` and the source stays.
   No toast.
3. **A folder tree.** Row menu on `Book` › Copy to… › Manuscript › Copy here:
   a second `Book` appears with the whole tree under it (its path `Book~…`). `Book` is disabled in that picker's
   list, as Move… disables it.
4. **Room loss.** Hold a document's outgoing Loro frames, type, and choose Copy. While
   the destination says “Copying…”, close the source tab and wait three seconds. Inject a
   terminal `history-cutoff` room error on its socket. No Copy request leaves and the
   destination says “Couldn't copy”. On a draft, repeat with Apply and Discard: the press
   does not leave and the existing failure notice names the press.
5. **A folder move during the wait.** Open one document inside a folder and one outside it.
   Hold and edit both. Copy the folder, then move the outside document into that folder in the
   same tab. Release only the original child's frames: Copy stays pending. Release the moved
   document's frames and check that both copies contain the held typing. Also try typing
   offline and reconnecting. A tab that has not opened the source does not wait for another
   tab's held frames.
6. **An unanswered Copy.** Let the server commit a Copy, but hold its response in the browser
   until the pending row offers Retry. Drop the response, then press Retry. The driver checks
   the original command ID; only one copy exists.
7. **A hidden draft at the target name.** With the mock model and a draft-mode Work, have a
   chat create `kb://Hidden/Sheet` and `kb://Hidden/Vault/Note`. Create the live folder
   `kb://Hidden`, a live `kb://Sheet` and a live `kb://Vault/Item`, and Copy to… both into
   `Hidden`: the copies take `Sheet` and `Vault`, not `Sheet (2)`, and the picker lists no
   hidden row.
8. **Regressions.** A same-system drop moves at once ("Move to Act 1", no ellipsis, no
    menu). A cross-system Move from the menu works. Move… opens
    its picker, with "Change position" where the row already is. A folder
    dragged over its own subtree refuses with "Can't go inside itself".
9. **The phone.** Emulate 393 px, touch and a coarse pointer over CDP (`Emulation.setDeviceMetricsOverride`,
    `Emulation.setTouchEmulationEnabled`). In the drawer, a row's menu offers Copy to…;
    the picker opens at the row's folder, and a pick lands the copy with no toast. A 393 px
    window with a fine pointer is the desktop shell: that is not a phone run.

10. **Draft source.** Follow the draft title drag in [Dragging from places that aren't tree rows](drag-sources.md).
    Hold the fork's outgoing frames before typing. Choose Copy, verify no POST while the fork is
    held, then release the frames. The copy has the draft typing; Live is unchanged.
