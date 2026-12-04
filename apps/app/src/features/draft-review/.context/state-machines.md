# Draft review state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [review lifetime](../DraftReviewProvider.tsx)
- [review toolbar](../ReviewBar.tsx)
- [review widgets](../../../core/editor/extensions/review-changes/ReviewChangesExtension.ts)
- [change navigation](../ReviewStepper.tsx)
- [press and Undo](../usePressCommands.ts)
- [account command journal](../../../client/draft-commands/draft-command-owner.ts)
- [Changes list and notice](../../project/shell/sidebar/ChangesSource.tsx)
- [page notice](../PageNotice.tsx)

[Review runtime](draft-review.md) describes the address and journal contracts.

## Review changes

The host reads its address or side slot; the editor supplies its current rows.

```mermaid
stateDiagram-v2
  [*] --> plain: a draft page
  plain --> reviewing: Review N changes (push)
  reviewing --> reviewing: the stepper, a press, Retarget (replace)
  reviewing --> plain: Close (where Review N changes was), or Esc (Back, or replace)
  reviewing --> plain: the last change pressed (at once)
  reviewing --> plain: a read finds no change and the list agrees
  reviewing --> other_chapter: a step past either end
  other_chapter --> reviewing: that chapter opens at its first change, or its last after ‹
  plain --> [*]: Live
```

An empty read waits for the list; a press of the last change doesn't.

## A press's Undo

Push the editor step at press time so later typing is undone first. The result
notice and editor share the Undo; tree history doesn't hold presses.

```mermaid
stateDiagram-v2
  [*] --> sent: a press (the editor step is pushed)
  sent --> [*]: it took nothing (the editor step leaves)
  sent --> in_force: the press changed something
  in_force --> pressed: Undo from the result notice or editor (Redo on a reply card)
  pressed --> in_force: no successful unpress answer (a brief toast; the editor step comes back)
  pressed --> ended: unpress settled, including skipped lists
  ended --> [*]
```

Skipped Spaces still report the shared result on the card. Apply and Discard
Undo is tab-local; reply Redo survives reload because the receipt names it.

Pattern: [a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).

```mermaid
stateDiagram-v2
  [*] --> shown: a command reports a result
  shown --> shown: a newer result replaces it
  shown --> [*]: dismiss, input or control action on its surface
  shown --> [*]: a press or local tree write lands
```

### A reply's Undo and Redo

Undo sends a pending create to Trash whole; Redo restores it to the draft
only if it's still in Trash. A Trash Restore instead keeps it in Live.

```mermaid
stateDiagram-v2
  [*] --> offered: the card's read offers Undo
  offered --> sending: Undo
  sending --> offered: Undo failed or nothing changed and Undo is still offered
  sending --> [*]: nothing changed and there is no Undo offer
  sending --> in_force: the card reads the Undo command ID
  [*] --> in_force: reload reads the Undo command ID
  in_force --> redoing: Redo or another history control calls unpress
  redoing --> in_force: unpress failed
  redoing --> offered: unpress landed and the card offers Undo
  redoing --> [*]: unpress landed and there is no Undo offer
```

Skipped Spaces do not change these transitions. The card shows the
shared result notice for Undo or Redo, even when every list was skipped.

Apply and Discard Undo is only in the original tab. Reply Redo survives reload
because the receipt names the server command.

The pattern:
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).
