# Agent writes with an interleaved editor

```sh
pnpm --filter @meridian/agent-edit exec tsx .context/qa/loro-write.probe.ts
```

No stack or model. The scripted editor writes between model reads and changes. Check that a rewrite or turn Undo doesn't take the writer's words, and that Apply, Discard and Live/Draft switches target the intended room.
