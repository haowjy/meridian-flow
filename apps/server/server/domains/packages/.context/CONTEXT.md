# domains/packages

This domain reads Mars packages from the writer's Agent files, saves them, decides which Agents and
skills are available, retains immutable definitions for the chats bound to them, and resolves execution
configuration. The model
is in the [Agent definition][definitions] and [package][packages] pages.

## Contracts

- `domain/mars.ts` is the only module in this domain that reads packages with
  `@meridian-flow/mars-schema`; the model gateway also imports the package for Mars's effort ladder
  and alias rule (`lib/gateway/`, `routes/api/models.get.ts`).
  A package is read whole by `readPackage` (Mars's `prepare`, `migrate` off) for its definitions,
  and judged by `checkFiles` (Mars's `check()`) for its findings, both once per `compilePackage`: it adds the package's `[package.tools]` to each Agent that does not name
  the key, and Flow adds no tool rule itself. Mars's manifest findings decide whether the schema is readable. Findings are
  causes only: an Agent of a package whose `mars.toml` has an Error carries that Error and nothing
  of its own about not being read, so every reader (the Agents tab, the Save result, `save_agents`)
  shows them as they are. `check()` reports a file's
  `changes` too: `field.restriction-lost` above all is a warning, not an error. A manifest error reaches each Agent as Mars's
  `package-tools.unreadable`. A lone file (a skill's listing, a package name) is still read with
  `read`.
- An `error` finding on a file, Mars's or Flow's, defines nothing: its Agent is unavailable, a skill
  file is not a skill, and a `mars.toml` with one makes every Agent of the package unavailable. A
  `warning` or `info` doesn't: it is shown and the Agent runs as its file reads (a restriction
  `prepare` dropped, `field.restriction-lost`, is a warning). `compilePackage` holds the table.
  Mars's levels are used as it grades them (Error: won't load; Warning: written but won't take
  effect; Info: nothing lost) except `definition.duplicate-name` (two Agents or two skills with one
  `name`, compared case-sensitively as Mars does): a Warning, because both work and the picker tells
  Agents apart by file; `fromMars` writes Flow's own message for it. A retired restricting key
  (`permission`, `disallowed-tools`, `field.retired`) says the Agent "is not limited by it". Warnings
  that lose a restriction (`losesRestriction`) come first in a Save.
  Mars never speaks of a path Flow couldn't read: `checkFiles` gives Mars an empty file there and
  drops its findings on it, so `flow.file-unreadable` is the only finding about that file.
  Info is kept in the package status and stored rows (the editor marks a key "not in effect" from
  `field.unknown`); `shownFindings` (`@meridian/contracts/agents`) drops it, and every list, chip,
  count, Save result and the `save_agents` text goes through it. Flow adds only what
  Mars can't judge: its tool projection, model availability, unreadable files, and whether a
  dependency name is held at the same level. A hand-made folder can stand in for that name.
  Compile keeps authored skill and subagent names
  and discards Mars's package-local `skill-ref.*` findings. A name only gets a verdict against a
  project's catalog.
- An unavailable Agent is stored with its diagnostics and no definition, so
  nothing can run it. `AgentRevision` is an available Agent; the store reads the
  runtime uses return only those, and `readThreadBinding` throws on a bound row
  with no definition. `CatalogRevision` is the row either way, for the catalog.
- Flow stores Mars's Agent and model-entry `sandbox` settings but does not apply them: there
  is no shell sandbox. Author document access with `tools` instead. Ordinary Flow tools stay
  available when unnamed, even if the file grants other tools. `"*": deny` opts into an allow-list;
  then document editing needs an unscoped grant. Flow projects `edit`, `write`, `move`, `delete`, `undo` and `edit_documents` to
  the single `edit_documents` capability,
  which also edits Work notes and Agent files. A deny under any of those names wins.
  A path-scoped write grant is ignored with a Warning and leaves existing write access unchanged.
  The binding derives its read/edit cap from this projection. The current chain caps
  document and Work mutations. A read chain drops all five document mutation tools and `save_agents`.
- Mars projects `tools` for `meridian-flow`; Flow fills the gaps for tools it publishes that
  Mars doesn't map. A tool neither recognizes is ignored with a Warning. A deny that cannot be
  scoped is broadened to a whole-tool deny with a Warning; an unscopable grant is not applied.
  `allow` and `ask` grant tools under an allow-list (`*: deny`); a deny wins either way.
  Flow's connection tools share one set for every connection, so an `mcp(...)` deny covers
  all three and a scoped grant under an allow-list grants none. Flow doesn't warn just to
  describe its normal handling of `ask`, approval, or connection grants.
- A revision's key includes `GRAMMAR_VERSION` (the Mars version and Flow's
  `flow-N`). Whoever changes the availability table or the tool projection bumps
  `flow-N`. A revision an older reader compiled is read again with the running reader
  when something selects it; a binding keeps its revision. Compile decides file validity, not name resolution.
- Package files are UTF-8 text only (`Record<string, string>`). Import review and writes use the
  same `buildImportFiles` map: give it the raw tree for one package, and `inspectTree` and
  `normalizeTree` (`mars.ts`) results from that same root. Scope subpaths and marketplace plugins
  before building the map. Inspect the whole package before applying the selection so an unchecked
  skill's support files do not become package text. Paths in the result are relative to that
  package; the map does not include Flow's `import.toml`. That record says where the copy came
  from and names its upstream baseline by digest. Read it independently of Mars: unreadable
  record text yields a warning, not a package error. The files query gives the import's
  title, URL, version, commit, whether it was chosen, and which chosen roots reach it through
  live manifests. A removed row uses its saved import record for identity so it can still show
  which live imports need it.
- **Inspect and Import** are separate presses (`POST /api/agents/imports/inspect` and
  `POST /api/agents/imports`). Inspect returns a commit pin, selectable source paths, what
  won't run or won't land, dependencies the requested level would gain, and the same package check Save
  uses. The request names the level even when it includes a project ID for catalog context.
  Inspect uses the same destination folder as Import, so the existing package in that folder
  does not count as a name conflict with itself. It writes nothing.
  Without an explicit URL ref, Mars picks the newest version tag from `listTags`, or the default
  branch if no tag is a version. A bare marketplace URL takes its first readable local plugin;
  an explicit plugin hint selects another. The other plugins' skill trees aren't part of that
  package, even when their roots overlap. Review includes the full fetched tree inventory for
  `./mf package inspect`, while selection paths are relative to the reviewed package.
  Paths that tree replay wouldn't store as spelled are left out and named in the review.
- **One live import per name per level.** `import-package.ts` finds the first folder with a
  matching `import.toml` name, or numbers the folder if the writer already uses that name.
  Re-import adds selected files without replacing existing text and remembers the union of the
  selections. Import prepares new rooms outside the level's write key, then checks the folder and
  the creation paths again under the key. If another write changed the plan, Import prepares
  against the new tree, up to five attempts. If all five plans go stale, Import asks the
  writer to try again and writes nothing. The file writes, `import.toml`, baseline and Save commit together.
  A broken or newer manifest lands unchanged with Save findings, not a fetch failure.
  Baselines use `AgentRevisionStore.keepSource` and `readSourceByDigest` at the `upstream`
  coordinate: just file bytes and a digest in `agent_package_revisions`, no definition rows.
- **Dependencies live beside their requesters.** `resolve-level.ts` asks Mars to resolve a
  manifest of the level's chosen imports, locked at each `[taken]` row and the commit just
  reviewed. Locked trees answer from kept baselines; a GitHub subtree is fetched relative
  to its folder but answered to Mars with repository paths. A marketplace import names its
  plugin in the manifest and records the plugin's content tree in `[taken.content]`, separate
  from the marketplace checkout. Mars reads a kept plugin's manifest from that baseline.
  Refresh reads the marketplace listing again; an older record without a content tree also
  needs the listing until the import is rewritten. If the level can't resolve, try again with
  just the new root and the same locks.
  Import never moves an existing dependency to another commit. If the new root still cannot
  bring its dependencies, its own files land and `[taken].unresolved` supplies one warning
  on `import.toml`.
- Mars selects items from each resolved root and Flow takes their union, mapping names back
  to source paths. Only missing packages and dependencies reached by the new import need
  full trees for selection: a retained baseline has the items already taken, not everything
  a new requester might ask for. A shared dependency gains new files without replacing
  the writer's text. Import writes and saves the whole set together. A folder the writer
  owns with no import record can satisfy the dependency's name without a second copy.
- **Update writes Live; Save still publishes.** `POST /api/agents/imports/update` refreshes
  the target in Mars without refreshing the other roots. A successful level resolve can move
  a shared dependency; a single-root fallback keeps the other copies locked. Marketplace
  imports use the same GitHub tag or ref selection as Inspect and keep the selected plugin.
  Update compares the kept baseline, the new upstream files and Live. It replaces or removes
  untouched text, creates absent new files and leaves edits and deletions alone. If the old
  baseline is missing, it only creates missing upstream files and keeps all existing text. Undo
  stays unavailable without the old baseline. A dependency no longer reached
  by any chosen import loses its import record and untouched files. Its folder goes to Trash
  only if no writer files remain.
  Up to date writes nothing. The files query gives Agent and skill rows their upstream
  comparison and the import its missing baseline paths. `GET /api/agents/upstream-file`
  reads a package-relative file from that same kept baseline, not the saved version or GitHub.
- Import, Update, and Undo prepare new rooms outside the level write key, then recheck the
  import records and the parts of the dependency graph or placement that the plan used. A
  changed graph replans; typing in a normal file does not. The file writer merges or keeps
  concurrent edits, and Update records what actually changed for Undo.
- **Undo update uses the same live write key.** `POST /api/agents/imports/update/undo`
  reads the whole update group named in `[previous]` before writing. An incomplete group or
  missing snapshot leaves Live alone, as does a retired dependency whose name or import record
  path is already occupied. The files query uses the same Undo eligibility check. Undo merges a replacement back to its earlier text,
  removes a creation only if untouched and recreates a deletion only if still absent.
  An added dependency's record marks that it had no prior version. The requested package
  holds the records and deleted paths of retired dependencies so Undo can restore them without
  leaving a live import behind. Undo clears `[previous]` and does not Save.
- **A package is used only once it is saved.** The catalog reads each package's latest Save
  (`agent_package_saves`, append-only: the row with the highest `seq` is the saved version, a null
  revision means the package was removed), never the files. `package-levels.ts` builds the three
  levels from either source (`fromFiles`, `fromSaves`) and shares one compile cache by content
  digest; a saved version's package is read once per process by its immutable row id. A package is
  a level's own files (folder `""`) or one import (`packages/<name>/`, `splitLevel`).
- `save-packages.ts` is the one Save path, behind `POST /api/agents/save` (the writer) and the
  `save_agents` tool (the AI, `lib/model-tools/save-agents.ts`). Per package, independently:
  `keepLastGood` drops files with Errors from the new revision and restores their previous
  usable text where available. A rejected skill's directory is held together so the saved skill
  doesn't run against different support files. A rejected manifest uses its previous good text
  (the ordinary default if the level root never had a manifest); then Save checks siblings
  against that manifest. An import with no valid manifest cannot publish a revision yet: the
  result names the manifest problem and each change still waiting on it. Warnings don't block Save.
  Save reports name warnings against the resulting saved catalog, after every package has settled.
  Findings leave the server attached to their files, including in the tool result. The app groups
  repeated Warnings for display without changing which file owns each finding.
  A standalone Save reads a repeatable-read cut of the tree and its admitted document text.
  Import saves its own writes under the level write key. Save publishes
  one revision per changed package, and otherwise answers `unchanged`. Both outcomes name the
  files that saved and those that did not, with reasons, in a normal response. Saves and Undos
  take the level's project or account write key.
  `AgentRevisionStore.settleSave` is a Save's whole decision under that key: it
  reads the latest Save row, applies the last-good rule, decides `unchanged` and adds the row in
  one transaction, so a concurrent Save is never put back by a decision made on an older read
  (only the captured file cut is read before the lock). `undoSave` runs in one transaction:
  after the stale check it prepares `AgentLevelFiles.prepareFiles`,
  then calls the prepared `applyFiles` to merge the previous save's text through the documents'
  own write path (`MarkdownDocumentStore.mergeCodeText`, which reads under the document owner's write key and merges against what it holds then; base: that Save's text, target: the previous save's text; the writer's
  text wins where both changed the same text) and then adds the row, so a failure changes nothing
  and a stale Undo answers `undone: false` with `already-undone` or `later-save`.
  Undo rows record `undone_save_id`; Save rows record writer or AI origin. The files query
  offers Undo only for a latest non-Undo row with a predecessor. A first Save has no Undo.
  Save and Undo publish an agent-files hint after commit, even without document changes. Undo never creates or deletes a file. The user level's
  documents resolve from the account, not from `projectId`.
  `applyFiles` reads the live tree under the level's write key. With both a base and a
  target, it merges into a text document or keeps a missing file missing. With only a
  target it creates a file only if the path was vacant when prepared and is still
  vacant. With only a base, it sends to Trash only a document that still holds that
  text. A folder, blocked ancestor, prose document or stored file is skipped. Only
  requests for new files must call `prepareFiles` outside the transaction; Undo of a
  Save still prepares inside its transaction.
  The files query compares the raw files to the latest Save, not what `keepLastGood` would
  publish. Its `changes` list only added, edited or deleted text. An unreadable file is a finding,
  not a deletion. A package with changes or Errors is `unsaved`, even if the text matches the
  latest Save. When a published package's files are gone it is `removed`.
  The Save result lists held paths as errors, not as published changes. `editDigest` identifies
  the raw cut independently of its changed paths.
- `list`, `resolvePrimary`, `userSkills` and `resolveSkill` read saved versions. A new chat binds the
  newest saved Agent of the selection's name; the selection's revision id is used only when that
  name is no longer saved, and then only if a Save of the account or the project (the caller has
  authorized it) points at its package (`readSavedRevision`), or it is a built-in. The same
  version also stands in when the newest one cannot run, so Send is not refused over a later Save. Definition rows
  are written when a chat binds or a skill is invoked, never when the picker lists; the picker's ids
  are computed (`agentRevisionId`) from the saved packages compiled in memory. Rows are immutable and
  shared by every account that has the same bytes; they are not collected yet. Chat creation requires a selection. A
  collaborator fork without a selection resolves the catalog winner for General.
- A level owns every name it contains, readable or not (`combine-agents.ts`): project over user over
  built-in; within a level the root wins silently over its packages, and two packages bringing one
  name are both renamed `name__package` while the bare name stays as an unavailable item. Rename uses
  the name before any rename for shadowing. All of it is computed over the saved versions, so a new
  project `critic` hides nothing until it is saved, and saving one import can rename another's Agent.
- `mode` controls where an Agent is listed. `mode: primary` appears in the chat picker;
  `mode: subagent` appears in the subagent roster; leaving `mode` out lists it in both.
  A chat can bind a named Agent regardless of mode, and a named spawn can resolve
  a retained roster entry even if the prompt leaves it out. `user-invocable: false`
  still hides an Agent from the picker and prevents binding it to a chat.
- `resolve-agent-names.ts` walks an Agent's reachable roster through those same catalog winners.
  If two imports in one level clash, an Agent in one of them can use its own package's item
  by the bare name. Other Agents must use an alias. A missing, broken or ambiguous reference
  gets a `flow.name-missing` Warning and drops out; an explicitly listed subagent may be
  `model-invocable: false`. Model availability is checked at spawn, not while the graph is built.
  Preloads ignore both skill invocation flags; offering a model activation or a writer's slash
  invocation still checks the respective flag.
- `save_agents` is in the default tool catalog. When granted, the prompt lists it by name
  without advertising its schema. It requires the document edit capability; an explicit
  allow-list must grant both. A rule granting `save_agents` without `edit_documents` gets
  a Warning and the Agent cannot use the tool. Calls must name the packages to save;
  there is no "all" target.
- `files` is read from the files, not the saves: every level's Agent and skill file, winner or not,
  with its reasons (errors only), its `change` since the saved version, whether it is listed for the
  writer (`pickable`: chat picker for Agents, slash picker for skills), what it hides and what hides
  it (`layerByName`), and every package's Save state. A
  file's name warnings compare the files as edited to the current saved catalog in that project.
  `savedFile` reads a file's text by that path as its package's latest Save holds it, a built-in's as shipped.
  Routes: `GET /api/agents/files`, `GET /api/agents/saved-file`.
- A binding pins the root's skills and roster and a graph of named targets keyed by
  definition revision id (`configuration.agents`). Each node pins only names: skills and roster,
  not execution settings. Each skill pin carries its catalog name, physical file path and
  digest of its whole folder. Spawn reads the graph; fork and same-Agent handoff copy the
  binding. A skill invoked with `/` keeps its own pin and reuses it for later invocations.
- `refreshBinding` uses the current winner for a still-declared name if it resolves; otherwise
  it keeps the pin. If a named Agent disappears, its retained branch stays runnable. Removing
  a declaration from an Agent itself drops that name on refresh. `runsDifferently` in
  `agent-binding-names.ts` compares the reachable Agent definitions, execution settings, resolved names
  and skill-folder digests, not revision ids; saving an unrelated file does not mark the Agent
  stale. Editing a model's `when` note leaves the Agent's own chats current but refreshes a
  parent that shows the note in its roster. Invoked skills pick up new folder contents when still offered. A removed model can
  trigger refresh before a turn. A child keeps its Agent revision and rebuilds its configuration
  with the same model list and invocation patch as spawn. Its tools cannot exceed either the
  caller's current grant or the child's original grant; document access follows the resulting
  tools. Patched skill pins that no longer resolve stay pinned. The runtime replaces the binding
  inside the compaction transaction or before a turn if the model was removed. A catalog read that fails during compaction keeps the
  binding and logs `binding_refresh.failed`. The chat's read-only Agent view reports the
  effective binding and marks it stale when a compaction would change what runs.
- A level root with no `mars.toml` is a package named for the level. When package-wide tool
  rules are supported, deleting that manifest drops them.
- The Agent-file adapter reads live source rooms in bounded batches in one database snapshot.
  Source text needs no Markdown link resolution. A warm read reuses text only when its content
  sequence still matches.
- `effectiveConfiguration` supplies model and effort at turn start and to
  `GET /api/threads/:id/agent`. The turn keeps those settings across its tool calls. `followRemovedModel` only writes a retained replacement binding,
  never the chat override or the effective model settings it returns to the turn.

- **Fetching a tree** goes through the `PackageFetcher` port (`ports/package-fetcher.ts`): `fetchTree({ url, pin? }, budget)`
  returns the resolved commit SHA, the ref and import root the URL named, and the files as bytes under that root.
  `listTags` returns tags with their peeled commits using GitHub's paginated tag list; `resolveRef` answers
  the resolver's branch, tag or commit needs. A
  `pin` (the `commit`, `ref` and `path` an earlier fetch returned) makes the fetch read exactly that commit with no ref call, so import's second call matches inspect's and survives a deleted branch. A returned tree is read-only. `createGithubPackageFetcher`
  (wired in `lib/compose.ts` behind `createPackageFetchCache`, which keys recent trees by credential scope, URL and full pin so a repeat
  costs no download) resolves the longest leading run of URL segments that names a branch or tag (one `matching-refs` call per kind), peels annotated tags to a
  commit, and streams `codeload.github.com`'s tarball through gunzip and a tar reader. One `FetchBudget` per import
  (`createFetchBudget`, limits in `FETCH_LIMITS`) is counted as bytes arrive; crossing one throws
  `FetchBudgetError` naming it (`download`, `expanded`, `entries`, `wall-time`). Every request hop must be on github.com,
  api.github.com or codeload.github.com. Composition picks a credential and its cache scope for each
  writer. Today everyone uses the configured `FLOW_GITHUB_TOKEN`, which goes only to api.github.com.
  Archive paths that are
  absolute, use `..` or repeat are refused; links are dropped and listed, files over 2 MB are dropped and listed, and
  files under `node_modules/`, `.git/`, `dist/` or `build/` directories, and archives are skipped without a word.
  `./mf package inspect` and `./mf package import` call the writer routes.
- **The writing pack** is an ordinary saved account import of `haowjy/creative-writing-skills`
  at v0.11.1 and its selected dependencies. Regenerate the pinned archives with
  `bun tools/dev/vendor-writing-pack.ts`; do not edit the bundle. Only the automatic grant
  uses the offline bundle fetcher. Manual imports and Update read GitHub.
- Auth reads `users.writing_pack_given_at` with the account row it already takes.
  If unset, a detached task takes the account write key and checks again, then commits
  the timestamp before importing to `~/.mars/`. A failed import does not fail sign-in
  or retry on the next request; a writer can import it again from the Import dialog.
  General is the only built-in. A chat bound before a built-in was removed still runs:
  its bind installed the Agent definition and package revision rows the turn reads.
- Callers authorize source, Project, and thread access before selecting or
  binding. Root, child, fork, handoff, and derived-primary creation bind through
  the threads domain's atomic operation.
- The store is an internal port, and app composition shares one transaction
  owner with thread repositories so a completed transaction cannot leak writes.

Checks: `tools/qa/probes/agents-through-mars/run.mts` (database) and
`tools/qa/agents-through-mars/server-gate.mts` (running stack); the fetch budgets by
[`qa/package-fetch.md`](qa/package-fetch.md).

[definitions]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/definitions.md
[packages]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/agents/definitions.md#packages-and-availability

### Agent models

Flow chooses the first offered entry in an Agent's `models` list, skipping
`no-fallback` and glob entries even when they match an offered model. If no
entry can be chosen, Flow uses its host default without inheriting a rejected
choice's name. An explicit chat or spawn pick beats the Agent's default when
offered. Flow resolves IDs and the aliases in its model picker; it doesn't run
Mars's CLI harness routing or user config overlays. Package status and Save
use the same model lookup and choice as the catalog. If a nonempty list falls
through to Flow's default, both report one Warning. Otherwise, unoffered
entries are Info and stay out of the Save result and the open file's chip.
None of these findings stops a file from saving.

`agent-model.ts` applies an entry by the name used to choose the model, not by
every alias the ID can answer to. A chat pick stores the row's ID. For that row,
use its picker name if the profile lists it, otherwise the ID. Picking the
Agent's own row clears the override and keeps the name the Agent chose by. Mars
still accepts `model` and `model-policies`: `mars.ts` folds them into the same
list, keeping legacy exact-ID, alias and glob matching. Globs use only `*`, set
effort the entry leaves unset, and never add a fallback or a `when` mark.

An explicit effort beats the entry's `effort`, then the Agent's base effort.
An entry with `effort: auto` requests the model's own default. Entry sandbox,
approval and network do not affect Flow. A chat uses its retained model and
effort until its binding refreshes. A chat model override looks up effort
against the retained revision, not the latest Save. Compaction resolves the
current primary Agent from its list again. If a retained model leaves the
host, Flow tries to replace it before the next turn. A spawned child keeps
its revision and spawn effort override. Its parent's named roster shows each
authored model choice with its `when` note.

**Picker contract.** `GET /api/agents` gives each Agent's resolved default
model and base effort. `GET /api/threads/:id/agent` gives the next turn's
effective model and effort, the chat's overrides, and its default model and
base effort. Both return `modelDefaults` for models with a matching entry.
Join by the ID from `GET /api/models`. Each row gives the requested effort
before applying the model's ladder and the first matching `when` note, if any.
A null effort uses the model's own default. For an unmarked model, use the
base effort.

Both picker reads report `nameWarnings` from the same resolver as the Agent
file editor. They check the selected or retained Agent definition against the
saved catalog, not unsaved edits. A warning describes a name the catalog
cannot resolve now; a started chat can still run a skill or Agent it pinned
earlier.
