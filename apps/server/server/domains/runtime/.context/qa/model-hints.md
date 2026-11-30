# Per-model prompt hints

Use a debug-enabled mock stack in your checkout. Do not call a live model
other than `deepseek-flash` while the authorization question is open.

1. In the browser, send two messages in a fresh chat. After each, inspect the
   [debug preview and captured request](../../../../../../../docs/debugging.md#inspect-model-context).
   Neither has a `Hints:` heading or any tool hint fields. The preview after
   the first send says `baked: true`.
2. Temporarily select `writer-names` for `mock-llm-v1` in the local
   `promptHintsFor` lookup and restart only your stack. Keep the same open
   chat. Its preview has one `Hints:` heading at the end of the system
   prompt; no tool description changes. Send from the browser and compare
   the capture with the preview. The chat is still baked. Remove the
   temporary assignment, restart and check that the heading is gone.
3. Add an unknown hint name to a disposable serving row: the registry rejects
   it at load. With a valid name on the routed serving row, verify the
   assignment by its canonical id and check that `models:refresh --dry-run
   --api <local-snapshot-fixture>` prints that hint's own evidence. Do not
   commit probe assignments or refresh the snapshot.
4. In the [Scratch compaction probe](scratch-compaction.md), check that the
   stored marker has the Scratch facts without a `Hints:` heading. A
   tool-free notes response still proceeds to the summary.
