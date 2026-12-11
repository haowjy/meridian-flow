# Model tool state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [mini-bash handler](../mini-bash.ts)
- [document filesystem](../mini-bash-fs.ts)
- [worker runner](../mini-bash-runner.ts)
- [bash tool contract](../../../domains/runtime/.context/tools.md#bash)

See the [machine index](../../../../../../.context/state-machines/index.md).

## Mini-bash call

One `bash` tool call, from permission resolution to ordered document flush.
Mount, patch and worker-isolation rules are in
[tools.md](../../../domains/runtime/.context/tools.md#bash).

```mermaid
stateDiagram-v2
  [*] --> resolving: bash tool invoked
  resolving --> denied: tool call refused
  resolving --> queued: worker pool full
  queued --> aborted: Stop while queued (no worker started)
  queued --> done: deadline while queued (exit 124)
  queued --> executing: a slot frees
  resolving --> executing: worker runs command over FlowDocumentFs
  executing --> aborted: Stop (worker killed, nothing flushed)
  executing --> done: deadline (worker killed, exit 124, nothing flushed)
  executing --> planning: command exits
  planning --> done: read-only (no staged changes)
  planning --> flushing: staged changes exist
  state flushing {
    [*] --> steps: folders, moves, blocking deletes
    steps --> writes: staged document writes
    writes --> held_back: earlier step or write failed (trailing deletes skipped)
    writes --> deletes_settled: all earlier changes landed (trailing deletes run)
  }
  flushing --> done: merge read and write evidence
  denied --> [*]
  aborted --> [*]
  done --> [*]
```

- **No flush on Stop or deadline; deletes hold on earlier failure.** One wall-clock deadline covers queue wait and execution. A stopped or timed-out command flushes nothing, and trailing deletes are held if an earlier step or write failed so `cp a b && rm a` never loses `a`.
- **Denial during execution.** `FlowDocumentFs` asks the host's file grant before staging a write, `mkdir`, `mv` or `rm` and throws `EACCES` or `EROFS` inside bash, so a refused step fails in place without dropping earlier output.
- **Read frontier and evidence.** Writes plan against what the call read (never the current head), one Undo receipt per touched document, and read-only calls still emit their read evidence so a follow-up `write` plans against what `bash` showed.
