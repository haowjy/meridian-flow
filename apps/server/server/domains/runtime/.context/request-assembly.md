# Request assembly and the frozen prefix

This context covers the Agent, system prompt, history, and cache hints sent to a
model. A thread's cached prefix (system prompt, advertised tools, and history)
changes at named prompt epochs, image-removal breaks, and when a model switch
or deploy changes its live hints.
Rationale: the [frozen prefix][kb-frozen-prefix], which also covers
cache warmth.

## Bound Agent and prompt

A chat can run on another model and at another reasoning setting than its Agent's:
`threads.model_override` and `threads.effort_override`, set together by the `thread_set_overrides`
command and never part of the binding, so a compaction's binding refresh keeps them.
The same command can select a saved Agent revision. Selection changes the bound
Agent and overrides, not the active prompt bake.
`followedThreadBinding` reads the retained binding and applies
`agentCatalog.followRemovedModel` for the next turn's model and effort.
The runtime reuses those settings between tool steps. Tool permission
comes from the retained binding and its spawn ancestors, not from the model.
A chat override applies while its row is offered; an
unavailable override stays stored and the Agent's choice runs. A chat effort
override beats the model entry and the Agent. The picker reads the same result
from the thread's Agent endpoint. Other readers call `threadModelId` (or
`lazyThreadModel` for its `ModelInfo`), and the summarizer uses the model on
the turn's request. There is one vocabulary, Mars's ladder (`effortLevels()` in
`@meridian-flow/mars-schema`: none, minimal, low, medium, high, xhigh, max), and the gateway is built with it
(`reasoningLevels`). An Agent file's `effort` (checked where Mars reads the file), a chat's override and the request's
`reasoning` are the level's name, unchanged: `xhigh` stays `xhigh`, `none` is off where the model lists it. `auto` and a
missing `effort` store nothing, the model's own default. Flow does not use mars-schema's `meridian-flow` host set. The
gateway's `resolveReasoning` runs a level the model does not list at the nearest one it does on the ladder, a tie going
up; a name off the ladder runs at the model's default.
`LIVE_TEST_MODEL` redirects at the gateway, so an override cannot bypass it. A change costs a
cache rebuild, already predicted as `model_changed`.

The immutable thread binding supplies the retained Agent body, resolved model,
tools, resolved effort, and invocation overlay. A writer's model override uses
the retained Agent's model list, not the latest Save. A spawn-time `appendSystemPrompt` is
additive, never a replacement. Missing binding fails before gateway dispatch;
catalog saves alone do not change a retained binding. A top-level chat checks for
a newer saved Agent at compaction: the successor's bake and first request read
the refreshed binding (`agentCatalog.refreshBinding`, computed in preparation),
and the compaction replaces the binding just before `beginPromptEpoch` without a
notice line. A child keeps its own Agent revision. If its model is removed, it
selects from that revision’s model list and reapplies its spawn overrides before its next turn; its
subagent and skill names re-resolve against the saved catalog, keeping pins that
no longer resolve;
the frozen prompt is not rebaked just for a model change. An
automatic compaction in the middle of a long reply continues that reply as the
successor (`continuingTask`), so the rest of the reply runs on the new
definition: prompt, tools, permission and model can change partway through
what the writer sees as one reply. A writer’s own fork keeps the source binding
and the bake at the cutoff; a collaborator’s fork starts unbaked. A handoff
with the same Agent revision takes the source chat’s active bake, not the bake
at the summary cutoff. A handoff with a different Agent revision starts unbaked.

The composed prompt layers the Agent body, additive overlay, frozen Work
context, available skills/descriptions, preloaded skill bodies, named spawn
roster (each subagent's model choices and `when` notes), the connections' catalogue (when the thread's policy has `mcp_call` or `mcp_describe`; its
connections are saved in the bake as `bakedConnections`, and a subagent takes its parent's held connections), tools held but not advertised (the bake lists them by name and advertises
`mcp_describe` and `mcp_call` even without connections; see [deferred tools](tools.md#registry-and-result-boundary)),
document dialect, plain-path guidance, and the subagent report
instruction last. Bound `skills.load` bodies are baked into the first prompt;
model-invocable availability controls `skills://` visibility, not preloading.
Slash inventory is separate from the bound Agent package and includes eligible
system/owner package files plus account installs.

## Prompt lifetime

The first assembly writes an immutable `prompt_bakes` row and wins the thread's
write-once `initialPromptBakeId` under the row lock. A later gateway failure or
cancellation does not remove it. The first bake commits with a successfully
prepared run start before the model call. Later requests reuse the baked system
prompt and tool definitions. [Model hints](tools.md#facts-and-hints) follow the
resolved model and are applied after tool advertisement; they never count as
tool changes.

Only an Agent swap or compaction starts a new epoch. `rebakeThread` saves the
swap boundary with the reply reservation; Anthropic requests omit reasoning
from before that boundary without removing it from stored turns. Compaction
commits its bake with the compaction turn through `beginPromptEpoch`.
Earlier cutoffs keep their original bake. The replacement prefix is cold.
Selecting an Agent in preview does not write an epoch; neither does saving an
Agent file, picking a model or effort, or waiting out the cache.

On a run start that reuses a bake, request preparation compares the current
tool definitions and connection pins against what the chat holds. If changed,
it appends a hidden `tool_updates` system turn to the reply reservation. The
model gets the delta in conversation, not in the prefix. Dispatch uses the
turn's full snapshot for that run. Later requests use the latest snapshot after
the bake on the active path. A failed or stopped reply does not carry its
announcement forward. A fork takes the snapshot through its cutoff; a handoff
takes just the bake and announces the delta on its first run. History
projection keeps notices only for the effective bake. A pending Agent swap
drops all old notices in both preview and request assembly; a completed
compaction or swap does the same for its new bake.

Request preparation loads Agent, prefix, history and reference state once, then
can render the prepared context again with the optional Scratch-update marker.
The run installs the prepared context and continuation only after the boundary
commits; a losing prepare attempt changes no in-process continuation state.

## History and cache

`context-builder.ts` renders persisted system turns, and user turns whose metadata
is `system_update`, as user messages and adds the `<system_update>` wrapper itself:
stored text is unwrapped. It preserves tool-call adjacency, and synthesizes transient
missing-tool results without persisting repairs. Child reports remain body-free;
the model reads them through `thread_report`.

Prefix warmth is predicted from durable facts: the resolved registry model,
previous successful assistant response, prompt-epoch bake, complete compaction
boundaries, image decisions, and cutoff lineage. Summary rows and handoff seeds
never supply warmth or a token baseline. Cache age uses the previous response's
request-start time against the TTL the thread kind requests (primary long,
subagent short); missing time is cold/unknown, and so is a provider that documents
no lifetime (Gemini). A thread's first request
predicts cold even when the provider serves shared leading bytes from cache, and
the first request after a compaction is cold because only an assistant turn's
response counts as a reusable prefix. A fork routes its cache key to the thread
that owns its cutoff turn. Prediction columns are non-null so the audited
summarizer decision always stores one. A deploy that changes rendered hints
costs one cold prefix per affected open chat. The durable prediction can still
say warm on that request because the bake and model have not changed.

The swap preview uses the same prefix predictor as the loop. The Agent catalog
resolves the candidate settings without persisting a binding refresh; runtime
compares that effective model and resolved effort with the last assistant response. On a cold read it prices the prior
response's input at the new model's cold and warm writer rates, including margin.
It returns no estimate under one credit. It checks reasoning only in the active
prompt projection, which may retain a tail from before compaction.

The loop places no cache breakpoints. The Anthropic adapter marks the wire
request itself (system, and the two latest user turns) for explicit-cache
offerings; see the [gateway context](../../../lib/gateway/.context/CONTEXT.md).

No Work context explains bare Scratch as the chat lineage's notes, shared by
forks/subagents at the first-chat handle. Named-Work Scratch remains the
Work's. Switching Work writes a notice and never moves notes or rebakes the
prompt. A bake stores the Work and draft it describes. Switching Work, choosing
another draft, or replacing a deleted draft queues the same refresh in the
binding's transaction. A request captures its destination from the latest
refresh it shows after the active bake, or from the bake itself. Every tool in
the response keeps that destination, including a subagent spawned in the
response; the tool does not read the chat's current draft.

[kb-frozen-prefix]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/request-prefix.md

Attached Space paths and modes are live request context, not part of the bake.
The runtime reads this inventory for the acting account when preparing each
turn and appends it to the baked prompt. Saving the initial bake does not freeze
the inventory.
