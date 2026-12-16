# Agents: selection, files and Save

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Selection

New-chat Send reserves the exact saved Agent revision and display snapshot.
Catalog changes cannot replace that choice. If the remembered Agent isn't
pickable, prefer the latest primary chat's Agent, then General. AI-started chats
don't inherit the writer's setup. Subagents keep their spawn selection (each
subagent's file chose its settings for its own job); no replacement Agent picker
or swap preview.

The chat's Agent, model and reasoning travel together in its setup command. An
unavailable model stays selected but the run uses the Agent's choice. Saving a
definition refreshes the read without replacing the chat's binding. Preview a
pending Agent selection only while its command is in flight; otherwise read the
retained binding, not the newest catalog revision.

## Files

The picker reads saved winners. The sidebar uses editable file rows but leaves
out definitions that saved name resolution shadows; the manager and Save still
read both levels. Do not substitute the picker query for the files query. Text edits require a hint even when the tree
didn't change. An Agents hint also invalidates catalog and slash-skill reads;
a first read in flight cannot be allowed to publish stale diagnostics. The files
read doesn't diagnose a brand-new room before its first Live write, but Save
validates whatever text the server has.

Agent and skill definitions use the ordinary document schema. Use Mars's emitter
in new templates so names that resemble YAML values stay strings, and seed only
an empty room. New Agents start with settings but no instruction prose; a
starter hint must not become part of the prompt. Leave mode unset for Agents
usable by both writers and other Agents.

Properties is the same frontmatter card as a chapter, with Mars fields only at a
definition path. Start Mars at chunk load and hold paint while it loads. Field
writes re-read the current node, validate the unfenced YAML splices against Mars
and dispatch descending ranges as single steps in one Undo group; batching
would replace unchanged text between the edits. The body never participates in
a field write. Invalid YAML can be repaired inside Properties; a missing block
requires an explicit Add settings. Raw is a read-only serialization, never a way
to edit the document or recover an unaddressable value.

Generic rows and `+ Add` read Mars's `fieldCatalog(kind)` for value shapes,
defaults and summaries, falling back to shape inference only for keys Mars
doesn't read. Specialized rows (such as `models`) own only the fields they
render and delegate remaining nested fields (such as per-model `sandbox`,
`approval`, `network`) to `NestedObjectFieldsEditor`. Tools and effort pickers
read Mars's `toolCatalog("meridian-flow")` and `effortOptions("meridian-flow")`
rather than local lists. Add rule uses Mars’s tool-key parser and catalog’s
pattern support, then writes through the same field splice as existing rules. Unknown and retired keys take their marks from Mars's
live diagnostics (`field.unknown` is Info, so it comes from
`reading.diagnostics` rather than `shownFindings`). `flow-use.ts` classifies
every Mars field (and `ModelEntry` field) as `uses`, `ignores` (shown muted and
editable with "Flow doesn't use this") or `describes`, typed against Mars's
field interfaces so a Mars bump with a new field fails typecheck until
classified. `PropertyPath` accepts numeric sequence indices so edits to nested
keys and sequence items splice only the changed range at any depth without
re-emitting untouched entries or dropping their comments.

## Save and upstream

The files query is authoritative. Package commands project unsettled work over it; edits land in Live immediately.
Errors can prevent a file publishing, not wipe its last working revision.
Warnings don't block publication. “Unavailable” is a runtime verdict, not a
rejected edit. Save that publishes nothing is an answer; An unanswered request replays; Retry is for a definite refusal. Keep diagnostics attached to the file (manifest included). Name warnings
come from the current project's catalog even for all-projects files.

Save Undo belongs to its Save, not the current edit state. Keep it with the
other package receipts so only the latest action puts Undo in the foreground. Reload restores the
offer and resumes any journaled Undo. Undo merges against the current files so it preserves
subsequent edits. The projected tree overrides a stale removal read when Undo
restores files. The sidebar uses package status for recoverable removed packages,
not tab memory. The AI's Save receipt uses the same content and Undo as the writer.

Read upstream identity from the manifest summary, not a path.
Discard and Take upstream's send one server Revert per package, optionally
limited to named files. Let the rooms and tree deliver the result; never
also write it through the editor. Their notice offers Undo of the changes
that landed, even if some files were kept. The package toolbar or manager frame
owns the receipt, not the row that disappears. Imports keep the same offer in
the manager even if the dialog was closed when the command settled. Unanswered
requests reuse the command ID.
[State machines](state-machines.md) cover Save, Undo and package update.
