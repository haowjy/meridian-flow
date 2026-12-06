# Request assembly and the frozen prefix

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [request preparation](../loop/request-preparation.ts)
- [prompt lifetime](../loop/begin-prompt-epoch.ts)
- [context assembly](../loop/context-builder.ts)
- [history and references](../loop/turn-context-assembly.ts)

See [frozen prefix and cache warmth][prefix].

## Bound Agent and prompt

A chat's model and effort overrides live outside its retained Agent binding
and survive refresh. Resolve against the retained revision, not the latest
Save; an unavailable override stays stored. Keep Mars's effort names
through the gateway. `LIVE_TEST_MODEL` redirects there, not at the picker.
Spawn overlays append to the system prompt rather than replacing it.

Compaction can refresh a primary Agent and its invoked skills. The
continuation may therefore use a new definition within one visible reply.
A child keeps its revision and reapplies spawn overrides if its model is
removed. Own forks inherit the cutoff bake; collaborator forks start
unbaked. Same-Agent handoff takes the source's active bake, not the cutoff
bake; different-Agent handoff starts unbaked. Slash inventory is not the
Agent's skill list; preloading isn't the same as making a skill invocable.

## Prompt lifetime

Commit the initial bake at successful run preparation, before the call.
Failure or cancellation doesn't remove it. Only a swap or compaction
replaces the prefix in a new epoch; a picker preview, Save, model or
effort change alone does not create one. Commit the new bake with
its boundary. Losing preparation must not install live continuation.

Tool updates change held access without rewriting declarations. Later
requests use the last effective update on their path, excluding failed
or stopped replies. A fork reads through its cutoff; a handoff gets only
the bake and announces its own delta. Filter notices to the effective bake
in both request and preview. [Model hints](tools.md#facts-and-hints) remain
live on the serving model, never part of the bake.

## History and cache

Store system-update text unwrapped; request projection adds the wrapper.
A transient tool result repairs request adjacency, not stored history.
Child reports stay body-free until read through their tool.

Summary responses and handoff seeds don't supply cache warmth or a token
baseline. Forks use the cutoff owner's cache key. Use the same predictor
and Billing margin for swap preview and runtime. A deploy can change
hint bytes without changing the durable bake/model facts the predictor
uses. Wire cache breakpoints belong to the adapter, not the loop.

The Work and draft a request shows bind every tool in the response,
including a spawn. Switches do not move notes or rebake the prompt:
a refresh takes effect when shown. Attached Space inventory is live
request context for the acting account, not frozen in the bake; it is
appended as a trailing `<system_update>` rather than mutating the system
message so mounting or unmounting a Space mid-chat keeps the cached prefix
warm. The baked system prompt separates cross-chat-identical sections from
per-chat sections (`workContext`, `connectionCatalogue`, `appendPrompt`,
`subagentGuidance`), and request assembly emits the per-chat sections as a
leading user-context block after `system` and `tools` so both `system` and
`tools` stay byte-identical across chats of one Agent on every provider.

[prefix]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/request-prefix.md
