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
  one document-edit capability. Scoped bash denies apply to commands (not the
  entire bash tool) and accumulate through delegation. Scoped bash grants don't
  give bash access. Scoped Bash matching is a guardrail, not a security
  boundary; the sandbox and file grants remain the boundary. Flow can't enforce path or MCP scopes: a deny is broader
  than written, and a scoped grant doesn't widen access.
- Only Save publishes. Space and account Agent files are Live in every mode; the
  Live cut, not a Work draft, supplies unsaved changes. Preserve the last good file
  on an error, including
  its skill support directory. A rejected manifest uses the last good one
  (or the default for a level root); an import with Agents or skills and no
  usable manifest can't publish yet, while a never-saved import with no
  `mars.toml`, Agents or skills is treated as plain text (no manifest error
  or unsaved changes). Warn about names against the whole resulting saved
  catalog, after the packages settle. Files queries compare Live document text with
  that Save, not with what a new Save would publish.
- Save takes a coherent tree/text cut. Undo merges toward the previous
  Save under the same owner key and adds its own Save record atomically.
  It never creates/deletes files or overwrites concurrent edits in conflict.
  The standalone Save action needs a predecessor; import receipt Undo can
  revert a first Save to no published revision. Only the latest Save can be
  reverted, and the import receipt owns the tree inverse. Publish
  the agent-files hint after commit even if no document changed. An
  acknowledged room batch can be in memory before its durable content
  sequence advances. Reads that plan package actions must not reuse text
  cached under that sequence while the room has buffered writes.
- Discard uses the same text change set as the files query, with the last
  Save as its target. Take upstream's uses the import's taken baseline.
  Neither publishes. Plan before locking; under the same owner key as Save,
  merge the change into the current text, keep obstructions and unreadable
  files (including binaries), and touch only the proposed document identities.
  New files go to Trash; missing files are recreated. Undo merges back what
  Revert actually wrote and restores its exact Trash delete IDs; it never
  reconstructs those files from text or deletes an edited recreation. The
  original outcome is immutable; a done Undo that names it consumes the inverse
  under that same owner key.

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

Package commands claim and settle their outcome in the owner write transaction
that applies their effects. Fetch and room preparation run before the claim.
A placement recheck that needs a new plan rolls the claim back. Level reads
use the surrounding owner transaction when there is one, so import's Save
can see its new rooms; standalone reads take a repeatable snapshot.

Import, dependency, baseline and Update behavior lives in
[Importing Agents and Skills][imports]. Edit traps:

- Share the destination and file map between review and import; scope to one
  package/plugin before inspecting the whole tree. Whenever Mars discovers
  Agent or skill items, store only `mars.toml`, `import.toml`, root licence
  files (`LICENSE*`, `COPYING*`, `NOTICE*`), and selected items' folders (each
  skill folder whole), dropping non-item repository files and unchecked items'
  subtrees; when Mars finds no items, land the tree as text. Keep Flow's import
  record independent of Mars validation.
- A package path ending in `.md` is an ordinary Markdown room. A Markdown tree
  stem occupies its tree name, but Mars and archives address the file with
  one `.md` suffix. Non-Markdown package files remain literal source. Compare
  Markdown in the shared serializer's written-link spelling, never using
  workspace or export aliases. Bind links to files already in the package
  plan or tree; missing paths stay literal instead of registering an ahead
  reference in a Space that may not own the package. Normalize the upstream map after Mars
  relocates files so a new import compares equal to its taken baseline.
  Revert and Update apply a three-way block merge to the existing room, and
  their inverses use actual text changed, not the requested target. Package
  merges use the room's ordinary update batch, with removals marked not to
  linger under an editor's caret; unseen concurrent typing still survives.
- The import record's `translator` names the Mars version and Flow's file rule
  (`IMPORT_TRANSLATOR`): bump it when the import file map changes, so Update
  re-translates a pinned import at the same commit. Folders left empty by an
  Update's deletions go with them.
- Prepare new rooms before taking the level key, then recheck placement and
  dependency facts (graph edits replan; typing doesn't). Undo a complete update
  group or none, recording what Update actually changed so Undo merges the
  inverse without overwriting later edits.
- Fetch cache keys must include credential scope and full pin; a shared budget
  covers downloads and inflation across dependencies. Never send GitHub API
  credentials to codeload or another host, and never let rejected paths or links
  become files. See [package-fetch probes](qa/package-fetch.md).
- Folder picks travel as ZIPs so local folders and archives share one path
  validator, archive reader, and import plan. ZIPs are bounded before parsing
  multipart, and accepted entries count against the same budget as dependency
  fetches. Oversized entries are noted without inflating them; actual
  inflation is budgeted too. The SHA-256 pins the archive bytes. The ZIP is
  sent for review, where a successful check stages the bytes under the acting
  account and digest in the import object store. Import needs only that JSON reference.
  The import sweep expires the bytes after seven days, rounded up to a day;
  re-inspecting the same ZIP refreshes availability without racing deletion.
  Staging expires independently of retained baselines and command outcomes. An upload is a chosen import, not an upstream or a dependency.
  Its resolver-only identity answers from the supplied tree or retained baseline
  and is never fetched. The baseline still marks which files changed.
- A receipt is scoped by actor, destination, and operation ID and committed
  alongside its effects. The command outcome alone answers replay; the receipt
  only holds the inverse. Undo restores the
  previous published revision (or none), and reverses actual file writes in
  one tree change. Delete only untouched created files of the same identity;
  merge replaced provenance, keep edited drafts and their manifest, and skip
  dependencies a remaining chosen package still needs. A later Save in the
  group ends the offer, rather than undoing that Save.
- Regenerate the vendored writing pack with `node --import tsx tools/dev/vendor-writing-pack.ts`;
  don't edit the bundle. Only automatic grant uses offline sources; mark the
  grant before importing so a failure never fails sign-in or retries on each
  request.

### Agent models

Use Flow's offered models, not Mars CLI routing or user overlays. Glob
and no-fallback entries may configure a choice, not select a fallback.
Apply an entry by the name used to choose the model; matching every alias
for the same ID can change effort. Picking the Agent's own row restores
its original choice name. Resolve overrides against the retained revision,
not the latest Save; use one resolver for the turn and picker. Save findings
about unavailable model entries don't make the Agent invalid.

[definitions]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/definitions.md
[imports]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/imports.md
