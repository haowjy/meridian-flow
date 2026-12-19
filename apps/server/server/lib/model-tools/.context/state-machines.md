# Model tool state machines

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [mini-bash handler](../mini-bash.ts)
- [sandbox-bash handler](../sandbox-bash.ts)
- [sandbox sync](../sandbox-sync.ts) and [sandbox fs scripts](../sandbox-fs-scripts.ts)
- [bash flush](../bash-flush.ts)
- [document filesystem](../mini-bash-fs.ts)
- [worker runner](../mini-bash-runner.ts)
- [bash tool contract](../../../domains/runtime/.context/tools.md#bash)

See the [machine index](../../../../../../.context/state-machines/index.md).

## Mini-bash call

One `bash` tool call, from permission resolution to ordered document flush.
The scoped Bash guardrail is shared by both tiers before either executes.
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

## Sandbox-bash call

One `bash` tool call routed to a subscribed writer's disposable Linux sandbox,
from lease acquisition and one-exec-per-batch pull through fast sync completion
or auto-detach to background (`SandboxTaskManager`), throttled live streaming,
KV-cache-aware check-ins, in-memory baseline diff, one bulk read, unified flush,
and selective baseline updates.

```mermaid
stateDiagram-v2
  [*] --> leasing: subscribed writer with sandbox backend
  leasing --> pulling: chat lease acquired (per-chat sync lock)
  pulling --> leasing: SandboxEndedError on first attempt (invalidate lease, retry once)
  pulling --> executing: one Space tree read; warm fast path (0 execs), else 1 plan exec (mkdir, put back a cut-off plan, unlink, staged moves, LRU) + 1 apply exec per ~32 MiB tar batch of bytes whose hash differs
  pulling --> executing: tree read failed (warm: last copy, push runs; cold: empty folder, push skipped; a line in stderr says which)
  executing --> leasing: SandboxEndedError before any output on first attempt (invalidate lease, retry once)
  executing --> aborted: Stop before detach (baseline untouched, nothing flushed)
  executing --> detached: background=true or sync wait (detachAfterMs..maxSyncWaitMs) elapses
  executing --> scanning: fast command exits before detach
  state detached {
    [*] --> running: taskId returned; lease stays held; streamFlushIntervalMs -> block.updated
    running --> running: PreExpiryWakeScheduler check-in (per-thread KV-cache-aware; coalesced; skipped if busy; maxCheckInsPerTask)
    running --> finishing: exit, stop, or maxTaskRuntimeMs timeout
    finishing --> [*]: serialized syncOut -> final block.updated -> release lease -> completion wake (if monitored & not stopped)
  }
  scanning --> batch_refused: >500 files or >100 MiB changed (baseline untouched)
  scanning --> flushing: within batch cap (1 bulk read exec for changed files; equal hash writes nothing)
  state flushing {
    [*] --> steps: inode-matched renames, restores from Trash, Trash of a text node given binary bytes
    steps --> text_writes: UTF-8 bytes, by document id
    text_writes --> binary_writes: objectStore.put + writeBinary (documentId of a tracked stored file)
    binary_writes --> held_back: any pre-failure, move, text or binary write failed
    binary_writes --> deletes_settled: all earlier changes landed (missing tracked paths deleted)
  }
  flushing --> updating: update in-memory baseline only for landed changes
  updating --> done: release lease, merge evidence
  batch_refused --> done: release lease, empty files list + stderr guidance
  detached --> done
  aborted --> [*]: release lease
  done --> [*]
```

- **In-memory baseline keyed by sandbox handle, serialized per chat.** Disposable sandboxes never outlive the server process (boot reaper, idle teardown, `invalidate`, `close`), so each chat's sync baseline lives in `WeakMap<Sandbox, Map<chatId, ChatSyncState>>` instead of a disk manifest file. Every fresh sandbox starts clean; pull and post-exec push acquire the per-chat sync lock so concurrent or background `bash` calls share one baseline. Tracked paths are passed on `stdin` and `lstat`ed explicitly after execution so Space docs in ignored folders, matched by `.flowignore`, or replaced by symlinks are never deleted.
- **Entries are keyed by document id.** Each holds the file's path (disk and Space agree), the version the sandbox was given (frontier, `updatedAt`, storage URL) and a SHA-256 of the disk bytes. A disk-path key would read a Space rename as a delete plus a create, and the pull would unlink the file and pull it again under the new name.
- **A file's disk path is its Space path**, segment for segment, a twin's `~id` included. Nothing is added or stripped between them, so nothing needs mapping back. The path an entry records is where the file actually is; it differs from the Space path only until the next pull lands a move the last one had to hold back.
- **The pull reads the Space tree once and applies it as one plan.** `listFiles` reads the chat's view (a Work's draft, Live for the agents root) in one go, comment sidecars left out, and one `listAccess` drops what the chat may not read. The plan exec then decides the disk in the sandbox, where it can see it: a file changed on disk since its base, or anything untracked (a detached task's output), is never unlinked, renamed over or extracted over. A move or extract whose target meets such a path (the same path, inside it or above it) is dropped, and a dropped move's source stays put, so chains settle (`a → b`, `b → c`, `c` dirty: nothing moves). Whole-folder renames collapse into one directory `mv`, and acyclic moves apply directly in topological order (a cut-off direct move is recognized on the next pull by its matching stamp at the target); only moves that form a cycle (swaps or rotations) stage through `.pull-tmp/` with a journal so a cut-off plan recovers, and the chat isn't fast-pathed until a plan lands. Extracts unpack into `.pull-tmp/x` and are renamed in only if the target still holds what the plan saw, so the after-call scan never sees a partial file. A blocked file stays out of the baseline and is tried again next pull. Content is read by document id, and rewritten only when its hash differs from the entry's, so a pushed text file does not come back with a new mtime and set off a rebuild.
- **A push tracks directory inodes alongside file inodes.** A tracked folder whose inode reappears at a new path lands as one tree move of the folder node (`Moved folder dir/ → dir2/`), carrying untouched files under it without reading or moving them individually; files inside it that also changed or moved land relative to its new place. A tracked folder truly removed on disk lands as a folder delete through the same rule as a file delete (leaving removing individual files inside a kept folder as file deletes).
- **A push writes a tracked file by its document id**, wherever the Space has the node now: a writer's move is followed, and a node in Trash is moved back first (a `mv` from a path pinned by `~<full id hex>`, which also reaches trashed nodes), so the edit never makes a new node or a twin. `flush()` sends every write whose document it knows as `name~<id hex>`, because its Space name alone may now name a twin, or read as another kind than the node (prose `report` reads as a text file to a program). Restore and write are two receipts in the same call. A node purged from the Space is gone; the sandbox's file arrives as a new one.
- **A tracked file keeps its stored kind; every write lands.** Text of any size into a text or prose node is written as text (the creation-time size fence does not apply). Bytes into a stored file go to `writeBinary` with the node's `documentId`. Every binary write keeps an agent tree receipt (op `create` or `replace`, tool-call id `<call>:<index>`) in the write's own transaction, so the change line carries an `eN` handle and Undo reaches it. Binary bytes into a text or prose node send it to Trash and create a stored file at the disk name, as two receipts.
- **The base moves forward with each push.** A landed text write records its frontier from the write's evidence and the disk hash, so the next push, including a detached task's, plans against what landed rather than the pull's older read. A detached task's evidence is stored against its tool-result block when it finishes, as a call's would be.
- **No silent loss on refusal, Stop, or failure.** Batch-cap refusals, pre-detach aborts, and failed writes leave the in-memory baseline untouched for those paths so fixes on the next call still sync pending edits.
- **Sandbox creates use the same address placement as tool writes.** The flush
  discovers new files under the Space's `.mars/` root even though it normally
  skips untracked dot folders. Text uses the document tools; binary intake
  binds a container grant before storing and placing the file.
- **A read that fails never refuses the command and never counts an unread file as created or removed.** If the tree can't be read before a push, the push writes nothing and says so in stderr; the changes stay on disk and sync after the next command. If it can't be read before the pull, the pull is skipped: a warm sandbox runs on the last copy and pushes against each file's base; a chat with no copy yet runs in an empty folder and pushes nothing, since its files would land beside the real ones, and the next pull starts that folder empty again. Refusing the call instead would turn a database blip into every `bash` call failing.
- **Unified delete holdback.** Moves, text writes, binary uploads, and pre-flush failures (a file that vanished before it was read) all run before deletes in `flush()`; any failure holds trailing deletes back.
- **Detached tasks hold their lease until exit.** While a background task runs, `activeLeases > 0` keeps the sandbox awake and metered; `unmonitor` suppresses check-ins and completion wakes without stopping the process or lifting `maxTaskRuntimeMs`.
