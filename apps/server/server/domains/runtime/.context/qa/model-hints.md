# Inject model hints into an existing bake

Use an owned debug-enabled mock stack. In a local, uncommitted `promptHintsFor` assignment, select `writer-names` for `mock-llm-v1` and restart without changing chats. Compare the [preview and captured request](../../../../../../../docs/debugging.md#inspect-model-context): still baked, exactly one trailing Hints heading, no altered tool descriptions. Remove the assignment and restart; the heading disappears. The [wrap-up marker](scratch-compaction.md) must never acquire it.
