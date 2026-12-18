# Request assembly and the frozen prefix

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [request preparation](../loop/prompt/request-preparation.ts)
- [prompt lifetime](../loop/lifecycle/begin-prompt-epoch.ts)
- [context assembly](../loop/prompt/context-builder.ts)
- [history and references](../loop/prompt/turn-context-assembly.ts)

See [frozen prefix and cache warmth][prefix].

## Bound Agent and prompt

A chat's model and effort overrides live outside its retained Agent binding
and survive refresh. Resolve against the retained revision, not the latest
Save; an unavailable override stays stored. Keep Mars's effort names
through the gateway. `LIVE_TEST_MODEL` redirects there, not at the picker.
Spawn overlays append to the system prompt rather than replacing it.

The composer (`assembleComposedSystemPrompt`) also writes the guide a connected-app chat gets from
`space open` (`surface: "connectedApp"`). That surface adds a short connected-app section, a
stand-in cowriting line while the base instructions are empty, and a `spawn` lead on the Subagents
list; the caller passes no skills, deferred tools or subagent guidance, because the MCP path has
neither `skill` nor `mcp_call` nor `return_result`. In-app output must stay byte-identical, so every
connected-app difference hangs off `surface`.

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

Every runner gives the model the documents a writer referenced, read at
send time, through one lookup (`referenceAttachments` in
[reference context](../loop/prompt/reference-context.ts)): the loop request
and the Claude harness's canonical history show the same context. A runner
never leaves them for its own tools to read.

Summary responses and handoff seeds don't supply cache warmth or a token
baseline. Forks use the cutoff owner's cache key. Use the same predictor
and Billing margin for swap preview and runtime. A deploy can change
hint bytes without changing the durable bake/model facts the predictor
uses. Wire cache breakpoints belong to the adapter, not the loop.

The Work and draft a request shows (`replyBinding`, pinned on `turns.{work_id,draft_id}`)
bind every tool in the response, including a spawn and hosted Claude MCP calls.
Target changes do not move scratch pad files or rebake the prompt: a refresh takes
effect on the next reply. Workspace details (Work, goal, status, write target,
scratch pad and upload paths, attached Spaces, and connections) are not in the
static system prompt, so `system` and `tools` stay byte-identical across chats of
one Agent on every provider. Instead, the rendered workspace block
(`renderWorkspaceText`) carries the active write-target and archived-Work rules
inline and is appended as a hidden `<system_update>` turn whenever the active
branch has not been shown one since its last compaction (its first turn, a
subagent's or fork's first turn, the first turn after compaction, or a branch
edited before the last shown block) or the workspace fingerprint (Work binding
and metadata, draft labels, write target, attached Spaces) differs from the last
block shown on that path. That is the only trigger: Work edits, rebinds and
write-target changes enqueue nothing for it. The fingerprint is pinned per turn
at run start, so a change made during a run shows on the next reply.

[prefix]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/request-prefix.md
