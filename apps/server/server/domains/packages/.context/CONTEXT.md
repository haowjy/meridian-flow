# Agent packages

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [compile boundary](../domain/compile-package.ts)
- [package workspace](../domain/package-workspace.ts)
- [bound selection](../domain/bound-agent-catalog.ts)
- [retained revisions](../adapters/drizzle-agent-revision-store.ts)
- [import contract](../domain/import/import-package.ts)

This domain is the boundary between editable Mars files and saved Agent
definitions that chats can bind. The catalog resolves only saved versions; the
workspace owns Live reads, statuses, and package writes. Share the level
reader so both interpret the same saves and retained sources. See [Agent definitions and availability][definitions].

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
  boundary; the sandbox and file grants remain the boundary. Named skill denies
  remove those names, including from explicit preloads. Plain `skill: deny`
  restricts the model to the skills bound from its profile; the tool can still
  load listed available skills. A spawn patch cannot add names outside a
  profile-only catalog or restore a caller's denied name. Neither deny
  changes the writer's separate slash menu.
  Flow can't enforce path or MCP scopes: a deny is broader
  than written, and a scoped grant doesn't widen access.
- Save, Import, Update, and a whole-package Trash publish. Removing one file does not publish. Space and account Agent files are Live in every mode; the
  Live cut, not a Work draft, supplies unsaved changes. Preserve the last good file
  on an error, including
  its skill support directory. A rejected manifest uses the last good one
  (or the default for a level root); an import with Agents or skills and no
  usable manifest can't publish yet, while a never-saved import with no
  `mars.toml`, Agents or skills is treated as plain text (no manifest error
  or unsaved changes). Warn about names against the whole resulting saved
  catalog, after the packages settle. Files queries compare Live document text with
  that Save, not with what a new Save would publish.
- Save takes a coherent tree/text cut. A file Save compiles the selected paths
  with the other files from the last Save, not other Live edits. The AI tool
  accepts the tool or shell path used for the edit
  and groups selected paths into one Save and one Undo per package. Only an
  explicit package root gives the tool the whole Live package. A publication Undo moves the pointer back only
  if that Save is still current, without rewriting Live text or chat bindings.
  An
  acknowledged room batch can be in memory before its durable content
  sequence advances; don't reuse cached durable text while writes are buffered.
- Discard uses the last Save as its target; Use original uses the taken
  baseline. Neither publishes. Plan before locking; under the owner key, merge
  against current text, keep obstructions, and touch only the proposed identities.
- The actor's action outcome holds the inverse: actual before/after text,
  identities and digests of newly created files, exact Trash delete IDs, and
  each publication the action made. Undo consumes the inverse under the same owner key
  as the write, so replay can't apply it again. Public command reads must never
  expose the inverse itself: it can contain text from a Space the actor has since
  lost access to. Neither copy nor export carries a command outcome.
- The server stores inverses, not browser Undo offers. An AI Save card keeps
  its command identity in turn metadata. The command lookup exposes only
  whether the inverse is available, never its contents.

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
A placement recheck that needs a new plan rolls the claim back. Bound replanning
to three attempts so repeated changes end in a retryable result. Level reads
use the surrounding owner transaction when there is one, so import's Save
can see its new rooms; standalone reads take a repeatable snapshot.

Import, dependency, baseline and Update behavior lives in
[Importing Agents and Skills][imports]. Edit traps:

- Share the destination and file map between review and import; scope to one
  package/plugin before inspecting the whole tree. Whenever Mars discovers
  Agent or skill items, store only `mars.toml`, `import.toml`, root licence
  files (`LICENSE*`, `COPYING*`, `NOTICE*`), and selected items' folders (each
  skill folder whole), dropping non-item repository files (reported in review's
  left-out list as `unowned`) and unchecked items'
  subtrees; when Mars finds no items, land the tree as text. Keep Flow's import
  record independent of Mars validation.
- A package path ending in `.md` is an ordinary Markdown room. A Markdown tree
  file keeps its extension in the tree: Mars, the editor, and archives use the
  same filename, so a `name.md` file cannot displace a `name/` folder. Non-Markdown
  package files remain literal source. Compare
  Markdown in the shared serializer's written-link spelling, never using
  workspace or export aliases. Normalize the upstream map after Mars
  relocates files so a new import compares equal to its taken baseline.
  Update plans replacements only for files that still match the old baseline;
  it moves the baseline even for files it leaves alone. The write merges only
  to protect typing after the plan. Unresolved package links stay literal both
  when creating rooms and merging into them. Re-import uses the same version plan, write, and publication as Update.
  Publish only paths the action wrote, including deletions; kept writer edits remain
  unsaved. The import record alone is provenance, not an unsaved change.
  Folders left empty by an Update's deletions go with them.
- Prepare new rooms before taking the level key, then recheck placement and
  dependency facts (graph edits replan; typing doesn't). An action's inverse
  covers the full group; obstructed paths keep later work, not the requested
  inverse. An emptied folder's Trash ID restores the tree it removed.
- The account and Space reviews plan independently but share in-flight GitHub
  reads on the same fetch budget, so one Check charges each read once.
- Public GitHub trees persist permanently in `package_trees`, `package_source_trees`, and
  `ObjectStorePort` (`packages/trees/sha256/<prefix>/<digest>.tar.gz`), keyed by canonical
  lowercase `owner/repo`, commit SHA, and subpath without credential scope because
  `codeload.github.com` stays strictly unauthenticated (private repos must never enter these
  public tables). `DrizzlePackageStore` queries `database` directly outside write-key
  transactions, writes the `.tar.gz` object before `package_trees` (and `package_trees` before
  `package_source_trees`), and never deletes rows or objects. `StoredPackageFetcher` shares its
  single-flight map and the store LRU across requests, and `cacheReleases` keeps `listTags` and
  `HEAD` for 5 minutes for Check, Import and signup (explicit Update reads them fresh); store failures emit `agent.package-store`
  warnings and fall back without refusing an import (while `FetchBudgetError` propagates and
  negative results are never stored). A shared budget covers downloads and inflation across
  dependencies. Never send GitHub API credentials to codeload or another host, and never let
  rejected paths or links become files. See [package-fetch probes](qa/package-fetch.md).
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
- Review reads both editable levels and defaults to the existing copy when
  the preferred level has none. Selecting a separate copy is explicit; the
  journal stores the reviewed destination and never switches it during delivery.
  Undo restores the previous publication of each package whose Import or Update
  publication is still current. Keep the import record and
  manifest when later edits leave the folder in place.
- A GitHub URL chooses a repository and optional subpath, not a version.
  Use the newest version tag or, if there is none, the default branch.
  Flow excludes dependency version selectors from Mars graph inputs without
  changing upstream files. Already-installed dependencies stay where they
  are until their chosen import updates; dependencies do not update on their own.
  A direct import makes the existing dependency a chosen import without moving it.
  A package folder delete or restore reconciles dependencies at that level
  under the tree owner key. On delete, unneeded dependency folders join the Trash
  entry of a deleted package that reached them; an unrelated orphan joins the
  same action; a commit that only deletes never restores anything, so deleting
  a required dependency leaves it deleted until its own Undo. On restore, a newly
  restored non-chosen dependency whose name a live folder already holds stays in
  Trash (avoiding a suffixed twin; hand-made folders without an import record are
  never re-trashed), and any missing dependency in the closure of the package
  folders restored by that commit is restored from Trash (newest entry first,
  transitively) with its publication. A chosen import stays unless
  explicitly deleted. The tree write updates publications for the affected
  group in the same transaction; a restore reverses only the publication still
  pointing at that Trash entry so later Saves stay put.
  Manager Delete records the root tree delete ID as its command inverse. Package
  deletes never appear in writer Trash. Existing chat bindings keep their retained revision.
  Version commands instead reconcile only the paths they planned; their
  inverse must not trash a dependency file the writer changed later.
  The reviewed commit identifies exactly what the writer saw; the taken
  commit and baseline support comparison and Undo, not release selection.
- The starter writing pack uses the same GitHub import as any other package.
  Claim the grant before importing so an unavailable upstream cannot block
  sign-in. A failed grant releases the claim and retries at most once an hour
  per server process: every authenticated request provisions the user, and a
  retry per request would spend the GitHub rate limit every Import shares.
  A chat with No Agent does not depend on the grant.
- Release checks run separately from the Agent files read and never write.
  `PackageSourceRouter` routes every URL caller (Inspect, Import, Update,
  signup, `checkUpdates`) by lowercase `canonical_id` (`github.com/<owner>/<repo>`
  or `packages.meridian-flow.com/<slug>`). Active marketplace/mirror rows answer
  `listTags`, `resolveRef("HEAD")` (highest semver via `selectVersion`, never
  `published_at`), and root `fetchTree` from `packageStore` with zero GitHub
  calls; archived packages and yanked versions are hidden from new lookups but
  stay fetchable through `findVersionTreeDigest` so retained installs keep
  resolving. Non-empty subpaths on `packages.meridian-flow.com/<slug>` fail
  with `path-not-found`; unmirrored commits or subpaths on mirrored GitHub repos
  fall through to the GitHub fetcher. `checkPackageUpdates` queries
  `latestFlowServedRevision` only (zero GitHub calls, skipping unmirrored GitHub
  imports). Marketplace tables are global and query `database` directly outside
  project/account write-key transactions. Explicit Import and Update use the
  same version planner; when the graph cannot settle, apply only the chosen
  import's own translated files and keep the installed dependencies. Update with
  `dependenciesOnly` keeps the package and installed dependencies at their
  current versions and installs only missing dependencies as non-chosen
  dependencies.


### Curated marketplace publishing and seeding

- Every published marketplace version's tree must install via `importSource(tree)` with no hint: refuse `inspectTree(files).kind === "marketplace"` at publish/sync time rather than letting installs guess `local[0]`.
- Direct ZIP publishes (`packages.meridian-flow.com/<slug>`) refuse non-empty `dropped` entries and cannot target an existing `github.com/*` mirror.
- Manifest `[dependencies]` naming an existing curated package by anything other than `https://${canonicalId}` are refused at publish/sync time so Mars never sees two sources for one package name; uncurated GitHub dependencies warn only.
- Admin publish/patch routes return `404` when `FLOW_MARKETPLACE_ADMIN_TOKEN` is unset and compare bearer tokens with `crypto.timingSafeEqual`. `seedCuratedPackages` calls the domain service directly (skipping slugs that already have a version) and logs failures without throwing.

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
