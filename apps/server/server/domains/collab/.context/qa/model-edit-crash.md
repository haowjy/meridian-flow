# Kill or park a model edit without a live stack

```sh
pnpm dev:infra
pnpm test:probes model-edit-kills model-edit-takeover model-edit-tree model-edit-evidence model-edit-locks
```

The [harness](../../../../../../../tools/qa/probes/model-edit-harness) owns a scratch database and a bundled child server with pool `max: 2` to expose a second connection held under a lock. Use its armed points for kills, holds, or lost claim (ending only the child's claim connection). Check that repair doesn't duplicate a committed edit, or lose typing accepted by the paused server while Undo holds the command lock.
