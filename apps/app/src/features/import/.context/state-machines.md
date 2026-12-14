# Import state machines (app)

Server import job truth lives in
[server import](../../../../../server/server/domains/import/.context/state-machines.md).

## Creation

Whether the server has the import this tab started (`RecordState.creation`).

```mermaid
stateDiagram-v2
  [*] --> local: the writer picks files
  [*] --> created: an import the server already listed
  local --> uncertain: the create is posted
  uncertain --> created: the server's summary is installed
  uncertain --> local: a 4xx on the first post
```

A 4xx sends the record back to `local` only when this was the first post. Once an earlier
create went unanswered, a refused replay cannot prove that create did not land, so the record
stays `uncertain` and Stop first replays the create and then stops it. This is
[a command that may have landed](../../../../../../.context/state-machines/command-that-may-have-landed.md).

## Local upload phase

What this tab is doing for the import (`LocalUpload.phase`; absent when it is doing nothing).

```mermaid
stateDiagram-v2
  [*] --> reading: files picked
  reading --> creating: the selection is read
  creating --> uploading: created, sending the awaited files
  creating --> stalled: the create or the first send failed
  uploading --> stalled: a send failed
  uploading --> missing: some awaited files are not in this selection
  uploading --> wrong_root: the folder picked is not the one imported
  stalled --> uploading: Retry, or by itself when the server answers after a lost connection
  missing --> uploading: the files are supplied
  uploading --> [*]: the server leaves uploading
  state "wrong-root" as wrong_root
```

One tab uploads an import at a time; a new attempt ends the old one only after
taking the Web Lock, and late answers from superseded attempts or stale
revisions are dropped.

## What the writer sees

Local Stop and Reading outrank the last server summary so server state can't
hide work the writer just started; terminal server truth outranks tab upload
phase.
