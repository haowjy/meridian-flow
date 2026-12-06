# Agent packages

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [compile boundary](../domain/compile-package.ts)
- [bound selection](../domain/bound-agent-catalog.ts)
- [retained revisions](../adapters/drizzle-agent-revision-store.ts)
- [import contract](../domain/import/import-package.ts)

This domain is the boundary between editable Mars files and saved Agent
definitions that chats can bind. See [Agent definitions and availability][definitions].

## Compile and Save

- Read the complete package through Mars with migration off. Compile decides
  file validity, not catalog name resolution. Drop package-local name
  findings; names may resolve at another level or from a hand-made folder.
- Errors prevent definitions, not file intake. A manifest error prevents
  its Agents from loading. Keep Mars's severity except duplicate names:
  duplicates remain usable by file, so warn. Show restriction-loss warnings
  first. An unreadable file has one Flow finding, not speculative Mars
  findings or a deletion. Keep Info in the raw records for editors; use
  `shownFindings` to exclude it from visible counts and Save.
- Bump the Flow component of `GRAMMAR_VERSION` when file availability or
  tool projection changes. Selecting a saved package can recompile an old
  revision; an existing binding keeps its revision.
- Flow does not apply Mars shell sandbox, network or approval settings.
  Project file mutations (including `save_agents` and Work edits) through
  one document-edit capability. Denies win; broaden an unscopable deny and
  warn, but don't widen an unscopable grant. Path-scoped writes don't grant
  broad edit access. Runtime also caps tools through the delegation chain.
- Only Save publishes. Preserve the last good file on an error, including
  its skill support directory. A rejected manifest uses the last good one
  (or the default for a level root); an import without a usable manifest
  can't publish yet. Warn about names against the whole resulting saved
  catalog, after the packages settle. Files queries compare raw edits with
  that Save, not with what a new Save would publish.
- Save takes a coherent tree/text cut. Undo merges toward the previous
  Save under the same owner key and adds its own Save record atomically.
  It never creates/deletes files or overwrites concurrent edits in conflict.
  Only the latest non-Undo save with a predecessor can be undone. Publish
  the agent-files hint after commit even if no document changed.

## Resolution and bindings

- A name is held by the highest saved level that defines it, even if it
  can't run. Within a level the root wins; colliding imports get aliases
  while their bare name remains unavailable. Refer to your own package's
  item by its bare name, otherwise use the alias. Use pre-alias names to
  decide shadowing. `mode` affects listing, not named resolution; explicit
  preloads ignore skill invocation flags.
- New chats prefer the newest usable saved name. Fall back to the picker
  revision only if authorized; unrelated accounts cannot select it just by
  knowing its ID. Don't persist definition rows on a list read. Atomic
  thread creation binds the Agent; caller authorization remains separate.
- Pins include the skill folder contents, not just the definition file,
  and retain the reachable Agent roster. A refresh updates declared names
  that still resolve, keeps disappearing names' pins, and drops names the
  Agent no longer declares. Compare runnable definitions, settings and
  pinned content, not revision IDs: saving unrelated files isn't staleness.
  A child's refresh stays on its original Agent revision and reapplies its
  invocation patch without gaining grants. See [request assembly](../../runtime/.context/request-assembly.md)
  for when refresh commits.

## Imports

- Inspect and Import are separate: Inspect writes nothing and provides a
  commit/ref/path pin. A pinned fetch uses that commit even if the branch
  disappeared. Share the destination and file map between review and
  import; scope it to one package/plugin before inspecting the whole tree
  and applying the selection. Whenever Mars discovers Agent or skill items,
  store only `mars.toml`, `import.toml`, and selected items' folders (each
  skill folder whole), dropping non-item repository files and unchecked items'
  subtrees; when Mars finds no items, land the tree as text. Keep Flow's
  import record independent of Mars validation.
- One live import per name at each level. Re-import adds selections,
  preserves local text and keeps dependencies locked. Dependencies live
  alongside requesters; a hand-made package can satisfy a name. A
  baseline has selections previously taken, not every upstream file.
  Resolve the current level through Mars, preserving reviewed pins; if
  necessary fall back to the new root. Its own files can land with a
  dependency warning.
- Import saves its writes atomically; Update and its Undo only change Live.
  Update compares the upstream baseline, new upstream and Live, preserving
  local edits and deletions. Without a baseline it only adds missing files
  and can't offer Undo. A no-longer-needed dependency loses its record
  and untouched files, not the writer's files. Folders left empty by its
  deletions go with them. The record's `translator` names the Mars version
  and Flow's file rule (`IMPORT_TRANSLATOR`): bump it when the import file
  map changes, so Update re-translates a pinned import at the same commit.
- Prepare new rooms before taking the level key, then recheck relevant
  placement and dependency facts. Graph edits replan; typing doesn't.
  Undo a complete group or none. Record what Update actually changed so
  Undo can merge the inverse, remove unchanged additions and restore only
  still-absent deletions.
- Fetch cache keys must include credential scope and full pin. A shared
  budget covers downloads and inflation across dependencies. Do not send
  GitHub API credentials to codeload or another host. Rejected paths and
  links cannot become files. See [package-fetch probes](qa/package-fetch.md).
- Regenerate the vendored writing pack with `node --import tsx tools/dev/vendor-writing-pack.ts`;
  don't edit the bundle. Only automatic grant uses offline sources; manual
  import and Update read GitHub. Provision once per account and mark the
  grant before importing: a failure must not fail sign-in or repeatedly
  retry on each request. The writer can still import it manually.

### Agent models

Use Flow's offered models, not Mars CLI routing or user overlays. Glob
and no-fallback entries may configure a choice, not select a fallback.
Apply an entry by the name used to choose the model; matching every alias
for the same ID can change effort. Picking the Agent's own row restores
its original choice name. Resolve overrides against the retained revision,
not the latest Save; use one resolver for the turn and picker. Save findings
about unavailable model entries don't make the Agent invalid.

[definitions]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/definitions.md
