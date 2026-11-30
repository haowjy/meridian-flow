# Draft paragraph text

A paragraph reads from one text doc. Live always uses the paragraph's block ID
as its doc key. A fork uses the key in its `d.text` record, or the block ID if
no record has been written. If the fork has no doc at that key, it reads Live's
doc directly.

```mermaid
stateDiagram-v2
  state "Reads Live's text doc" as Live
  state "Reads the fork's current text doc" as Fork
  state "Paragraph not in Live removed" as Removed
  [*] --> Live
  Live --> Fork: First draft write forks Live
  Fork --> Live: Discard points to a fresh key
  Fork --> Removed: Discard records the removal
  Removed --> Fork: Undo restores the order
  Removed --> Fork: Unread draft typing restores the order
  Live --> Fork: Undo selects the prior doc
  Live --> Fork: Server merges a late write
  Fork --> Fork: Server merges a late write into current doc
```

Discard writes only the structure record: a fresh key and the versions the
press read in its current and earlier text docs. Undo restores the prior
record, then merges any work that arrived since. A late write is a draft-peer
op in a retired doc that the record, Live and the current doc all lack. The
server checks when a record changes, when an old doc gets a batch, and on room
load. It imports the old doc into the current one and sends that update; no
tab judges late writes. A forwarded Live edit can arrive on the fork socket
before the Live socket. It does not count as draft typing.

A text doc that becomes current again takes Live's latest updates before a
reader uses it. Old docs do not receive Live updates and are kept until the
fork is retired. Compaction keeps the existing cutoff in Live and its forks while any fork
owns a text doc for that paragraph. Cutting one independently could strand
a delta sent by an offline tab. Text that was discarded
before the record existed still has the old character copies until its next
Discard.

Discard leaves blocks not visible in Live under a removal record, with their
structure and text keys intact. The binding does not keep that removal on
screen for the caret: the restored Live paragraph may already show the same
passage. This includes blocks that once
showed in Live before Undo of Apply. No Live text needs to take over. The
server runs the removal rule on incoming draft typing against removals written
by the fork, including removals of paragraphs still shown in Live. It leaves
removals inherited from Live alone. Undo also restores placement and keeps
later typing.

## Discarded changes

```mermaid
stateDiagram-v2
  state "Pending change" as Pending
  state "Discarded change" as Discarded
  Pending --> Discarded: Discard records the change
  Discarded --> Pending: Undo takes back the Discard
  Discarded --> Pending: Server sees a draft op absent from the record and Live
  Discarded --> [*]: Fork retired
```

A Discard that spans blocks, hides a draft-created block, or clears an
override records the fork-owned text docs it read. The structure values that
the press changes point to that record. While the record exists they show the
discarded result; when it leaves they show the earlier override. A later
explicit edit or Discard replaces the pointer in the same Loro map, so
reopening an older record cannot overwrite it. Text-only Discard of one
paragraph still uses the text-generation rule above.

The server checks the stored versions after import. An op already in Live
does not count, even if Apply preserved its draft peer. An unread draft op
reopens the change by deleting the record and importing the old text docs of
shown members into their current docs. Only override keys that still point
to that Discard reopen. The server then runs the removal rule, including for
removals the reopened structure exposes. It does not import the old text of
removed members: moving that text to a new key would bypass the removal's
read version. Reopen is not an Undo step. A tab may answer a removal before
it receives the server's whole-change reopen. Undo writes back the values
and text generations that the Discard changed.
