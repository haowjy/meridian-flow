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

Discard leaves blocks not visible in Live under an ordinary removal record,
with their structure and text keys intact. This includes blocks that once
showed in Live before Undo of Apply. No Live text needs to take over. The
server also runs the removal rule on incoming draft typing in a text doc
without a Live counterpart. A resend has no new ops. An unread draft write
restores any removed block on its path; Undo also restores the placement and
keeps later typing.
