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
stand-in cowriting line while the base instructions are empty, a `spawn` lead on the Subagents
list, and, when the chat runs an Agent, a section on what differs for that Agent over MCP (its model
doesn't apply, the listed tools it doesn't use, and the Flow-only tools its text names). The caller
passes the chat's skills as in-app, but no deferred tools or subagent guidance, because the MCP path
has neither `mcp_call` nor `return_result`. In-app output must stay byte-identical, so every
connected-app difference hangs off `surface`.

Compaction can refresh a primary Agent and its invoked skills. The
continuation may therefore use a new definition within one visible reply.
A child keeps its revision and reapplies spawn overrides if its model is
removed. Own forks inherit the cutoff bake; collaborator forks start
unbaked. Same-Agent handoff takes the source's active bake, not the cutoff
bake; different-Agent handoff starts unbaked. Slash inventory is not the
Agent's skill list; preloading isn't the same as making a skill invocable.
See [skills a chat's model can use](#skills-a-chats-model-can-use).

## Skills a chat's model can use

One resolver (`resolveChatSkills` in [available skills](../loop/prompt/available-skills.ts))
answers for the Skills inventory in the prompt, `skill`, and `skills://` reads, so the three
can't disagree. Every chat, primary or subagent, No Agent included, gets:

- the Agent's named skills (`load` and `available`), whatever their `model-invocable` flag;
- skills already invoked in the chat;
- every skill in the Space catalog whose `model-invocable` is true, unless the Agent is
  profile-only (plain `skill: deny`), lacks the `skill` tool, or denies that name.

The inventory lists `available` and the Space set; preloaded skills are already in the prompt.
A skill with both flags false that the Agent doesn't name stays invisible to the model.

The Space set is read live from the catalog on each read, the way the slash menu
(`userSkills`) is; it isn't retained on the chat. The inventory text still can't move between
turns: it is part of the bake, and a Save doesn't rebake. A skill added after the bake can be
invoked by name but isn't listed until a swap or compaction; one removed after it stays listed
and `skill` answers that it isn't available. An Agent's named skills stay pinned on the
binding because the Agent chose them; the Space set has no such owner, so pinning it would
only freeze a stale copy.

`skill` is offered to every chat whose Agent's tool rules allow it, whether or not the chat
has skills, so the tool list never depends on the catalog. With nothing to invoke, `skill` says
so and where skills are saved.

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
scratch pad and upload paths, attached Spaces, connections, and Live root `AGENTS.md`
instructions from Personal Space unless detached and from the current Space,
each capped at `READ_TOKEN_LIMIT` on a paragraph boundary; an attached Space's
`AGENTS.md` is not loaded up front, because it was written for chats in that Space) are not in the
static system prompt, so `system` and `tools` stay byte-identical across chats of
one Agent on every provider. Instead, the rendered workspace block
(`renderWorkspaceText`) carries the active write-target and archived-Work rules
inline, plus the `Instructions` section in every chat (opening with the
standing-instructions guidance, followed by any loaded `AGENTS.md` files or
where to create one; `AGENTS.md` text stays out of the fingerprint, so an edit
or a new file is not resent mid-chat: resending would leave the old and new copies
side by side in the transcript, and models followed the old one. The files reach a
chat when it starts, after compaction, or with an update sent for another reason) and is appended as a hidden `<system_update>` turn whenever the active
branch has not been shown one since its last compaction (its first turn, a
subagent's or fork's first turn, the first turn after compaction, or a branch
edited before the last shown block) or the workspace fingerprint (Work binding
and metadata, draft labels, write target, and attached Spaces) differs from the last
block shown on that path. That is the only trigger: Work edits, rebinds and
write-target changes enqueue nothing for it. The fingerprint is pinned per turn
at run start, so a change made during a run shows on the next reply.

Folder-level `AGENTS.md` files inside this Space or `~/spaces/me/` (depth ≥ 1) and any `AGENTS.md` in an attached Space (`~/spaces/<alias>/AGENTS.md` and subfolders) load on first access to a document in that folder, outermost first, through [space instructions](../../context/adapters/space-instructions.ts). `ToolExecutor.executeTool` returns the unwrapped section text on `result.folderInstructions` so each caller wraps it once: the in-app loop (`tool-dispatch.ts`) appends it as the final `<system_update>` text part of the triggering `tool_result` (and `@`-references / compaction re-shows store it on `read.instructionsText`), while both MCP surfaces (connected-app and hosted Claude) put it in their single `<system_update>` ([MCP server](../../../lib/mcp-server/.context/CONTEXT.md): renamed-slug notes, workspace, folder instructions, inbox). Triggering tools are `read` (tracked and binary), `edit` (target and `from.path` copy sources), file `write`, `move` destinations, `mini-bash` landed writes/moves plus exact single-file Space/mount reads observed in `mini-bash-fs.ts` on exit 0, and sync `sandbox-bash` landed writes/moves (sandbox reads are not observable). Reading an `AGENTS.md` directly or whole-file writing it with `write` marks it shown without echoing it; `edit`, `move`, and bash writes do not. Shown IDs live in `ModelEvidence` under `instructions:<documentId>` (never resent when edited mid-chat; loop lookups filter credited blocks to loop and compaction turns so runner switches reload; connected-app chats look across the whole thread, hosted Claude only at blocks since its running session began; hosted Claude CLI and external MCP clients may compact internally without resetting Flow's evidence). Strip attached instructions with `stripAttachedInstructions` in compaction elision and `thread_history`.

[prefix]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/request-prefix.md
