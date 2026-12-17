# Draft review state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

[Review runtime](draft-review.md) describes the address and journal contracts.

## Review changes

A draft page with changes reviews against Live unless the writer chose the
clean view; an address or side slot can name the focused change. The editor
supplies its current rows.

```mermaid
stateDiagram-v2
  [*] --> reviewing: a draft page with changes
  [*] --> plain: a draft page without changes
  plain --> reviewing: the first change arrives
  reviewing --> reviewing: the stepper, a press (replace)
  reviewing --> clean: Changes N, or Esc (an addressed review also goes Back, or replace)
  clean --> reviewing: Changes N, or an addressed review opens
  reviewing --> plain: the last change pressed (at once)
  reviewing --> plain: a read finds no change and the list agrees
  clean --> plain: no change is left
  reviewing --> other_chapter: a step past either end
  other_chapter --> reviewing: that chapter opens at its first change, or its last after ‹
  clean --> reviewing: another document or draft opens
  plain --> [*]: Live
```

An empty read waits for the list; a press of the last change doesn't.

## Compare with a text

An Agent file in the main pane compared with its package's original or its
last Save (`?compare=original|saved`). It has no draft and nothing to press:
the dock's whole-file action is the package's Use original or Discard. The
side pane has no address, so it never compares.

```mermaid
stateDiagram-v2
  [*] --> loading: Compare on a package-page or sidebar row, or a changed file's row
  loading --> comparing: the base text is read
  loading --> failed: the base is missing or can't be read (the dock says so)
  comparing --> comparing: the stepper, typing (replace)
  comparing --> [*]: Close, Esc or Back, or Use original / Discard (at once)
  comparing --> [*]: no change is left
  failed --> [*]: Close, Esc or Back
```

Opening it from another page pushes the file, then the compare, so Back
returns to editing the same file.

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

### Result notice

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

The pattern:
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).
