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
  Discarded --> Pending: Server sees a draft op beyond the recorded version
  Discarded --> [*]: Fork retired
```

A Discard that spans blocks or deletes an override records the fork-owned
text docs it read, any overrides it deleted (including the links between
halves of a split or join), the blocks the change showed, and the removals it
wrote. Text-only Discard of one paragraph still uses the text-generation rule
above.

The server judges the recorded docs after import. A resend alone brings
nothing back; a marked draft op beyond a recorded version brings back the
whole change even if the tab already restored one half locally. The server
restores missing overrides and imports the old text docs of shown members
into their current docs, then runs the removal rule. It does not import the
old text of removed members: moving that text to a new key would bypass the
removal's read version. Reopen is not an Undo step, and tabs can show one half
until they receive the server's write. The record leaves on reopen, the
Discard's Undo, or fork retirement.
