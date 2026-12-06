# Model tool state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [mini-bash handler](../mini-bash.ts)
- [document filesystem](../mini-bash-fs.ts)
- [worker runner](../mini-bash-runner.ts)
- [bash tool contract](../../../domains/runtime/.context/tools.md#bash)

See the [machine index](../../../../../../.context/state-machines/index.md).

## Mini-bash call

One `bash` tool call, from permission resolution through `just-bash` execution over `FlowDocumentFs` in a worker thread to ordered document flush ([`mini-bash.ts`](../mini-bash.ts), [`mini-bash-fs.ts`](../mini-bash-fs.ts), [`mini-bash-runner.ts`](../mini-bash-runner.ts)).

```mermaid
stateDiagram-v2
  [*] --> resolving: bash tool invoked
  resolving --> denied: resolveToolCall fails
  resolving --> queued: all 8 worker slots busy
  queued --> aborted: ctx.signal aborted (no worker started)
  queued --> done: deadline (no worker started, exit 124)
  queued --> executing: a slot frees
  resolving --> executing: BashRunner starts a worker, runMiniBash builds FlowDocumentFs there
  executing --> executing: read loads text and records base frontier (F0) and shown links
  executing --> executing: write, mkdir, mv, rm checks denial (EACCES/EROFS) and stages in overlay
  executing --> aborted: ctx.signal aborted (worker terminated, nothing flushed)
  executing --> planning: command exits (0 or non-zero), worker returns its plan
  executing --> done: deadline (worker terminated, exit 124, nothing flushed)
  planning --> done: zero staged steps, writes, or deletes (read-only)
  planning --> flushing_steps: fs.plan() partitions steps, writes, and trailing deletes
  state flushing {
    flushing_steps --> flushing_writes: mkdir, mv, and blocking rm settled
    flushing_writes --> flushing_deletes: staged writes settled, each keyed toolCallId:index
    flushing_deletes --> held_back: any earlier step or write failed (deletes skipped)
    flushing_deletes --> deletes_settled: all earlier changes landed (deletes run)
  }
  held_back --> done: merge read and write evidence, return BashResult
  deletes_settled --> done: merge read and write evidence, return BashResult
  denied --> [*]
  aborted --> [*]
  done --> [*]
```

- **No flush on Stop or deadline.** One wall-clock deadline starts when `run()` is called and covers both queue wait and execution. Stop or deadline while queued leaves the queue without starting a worker; while executing, both terminate the worker so what the command staged is gone and a stopped or timed-out command never leaves half its edits behind. Stop returns `bash was stopped.`; the deadline returns exit 124.
- **Denial during execution.** `FlowDocumentFs` asks the host's `FlowTree.denial` (`fileAccess.authorize`) before staging a write, `mkdir`, `mv`, or `rm`, throwing `EACCES` or `EROFS` inside bash (`patches/just-bash@*.patch` turns redirect denials into shell errors instead of uncaught exceptions that would drop earlier output).
- **Ordered flush and delete holdback.** `fs.plan()` keeps an `rm` inside `steps` only when a later step or write touches the same or nested path; every other `rm` goes to `deletes`. If any step or write fails during `flush()`, every trailing delete is marked failed (`not deleted, as an earlier change failed`) so `cp a b && rm a` never trashes `a` when `b` did not save.
- **Base frontier (`F0`) and one Undo receipt per touched document.** Each read inside the call records the document's `ObservationFrontier` and shown links in `bases`. Each staged write flushes once through `createWriteHandler` with `ModelEditKey` `${toolCallId}:${index}` planning against `bases` (never current head), so concurrent writer edits are not duplicated and every touched document gets one Undo receipt.
- **Read evidence survives read-only calls.** Even when `fs.plan()` has zero mutations, `mergedEvidence()` still emits every read's frontier and shown links so a follow-up `write` tool call plans against what `bash` showed.
