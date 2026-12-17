# Agents: selection, files and Save

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Selection

A new chat starts with No Agent. If the writer picks an Agent, Send reserves
the exact saved revision and display snapshot. Catalog changes cannot replace
that choice. Clearing the Agent is an explicit change; editing model or reasoning
alone leaves the binding intact. Subagents keep their spawn selection (each
subagent's file chose its settings for its own job); no replacement Agent picker
or swap preview.

The chat's Agent, model and reasoning travel together in its setup command. An
unavailable model stays selected but the run uses the Agent's choice. Saving a
definition refreshes the read without replacing the chat's binding. Preview a
pending Agent selection only while its command is in flight; otherwise read the
retained binding, not the newest catalog revision.

## Files

The picker reads saved winners; the tab and Save read all levels' files. Do not
substitute one query for the other. Text edits require a hint even when the tree
didn't change. An Agents hint also invalidates catalog and slash-skill reads;
a first read in flight cannot be allowed to publish stale diagnostics. The files
read doesn't diagnose a brand-new room before its first Live write, but Save
validates whatever text the server has.

Agent and skill definitions use the ordinary document schema. Use Mars's emitter
in new templates so names that resemble YAML values stay strings, and seed only
an empty room. Leave mode unset for Agents usable by both writers and other Agents.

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
rather than local lists. Unknown and retired keys take their marks from Mars's
live diagnostics (`field.unknown` is Info, so it comes from
`reading.diagnostics` rather than `shownFindings`). `flow-use.ts` classifies
every Mars field (and `ModelEntry` field) as `uses`, `ignores` (shown muted and
editable with "Meridian Flow does not currently support this property") or `describes`, typed against Mars's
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

The file toolbar projects local typing before the files query refreshes. Its
commands wait for that room acknowledgement, so an immediate action includes
the typing the writer just saw.

The file toolbar saves or discards only the open file. The package page and
sidebar apply those actions to the whole package. Save changes publication;
Undo Save leaves Live alone. The tab's query cache keeps one Undo offer per
package for its visible receipt; dismissing the receipt ends the offer. Reloading drops
the offer; replaying a journaled command from an older tab cannot open one.
The editor's own Undo is separate. The AI's Save card takes its command ID
from the chat turn, not from the tab's offers.

Compare opens the file itself in the main pane, marked against its original
or its last Save; the dock carries Use original or Discard for the whole file
([compare](../../draft-review/.context/state-machines.md#compare-with-a-text)).
An added file has nothing to compare with and opens plainly.

Discard and Use original send one server Revert. Let the rooms and tree
deliver the result; never also write it through the editor. A receipt belongs
to the surface that submitted the command, not a row that may disappear. Closing the manager
does not dismiss or cancel it. [State machines](state-machines.md) cover command
delivery and the Live file's relationship to publication and upstream.
