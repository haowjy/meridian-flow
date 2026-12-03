# features/agents — Agent selection

New-chat Send reserves the Agent and its exact saved revision with the display snapshot on the
local thread before persist. Catalog updates can't replace that choice. The writer's account
settings remember the last pick and the model and reasoning overrides per Agent. If the
remembered Agent can't be picked in this project, use the newest primary chat's Agent if
available, then General. AI-started chats don't inherit the writer's setup.

| Surface | Behavior |
|---|---|
| New-chat composer | Interactive picker until creation is reserved. |
| Open, writable primary chat | Clicking an Agent, model or reasoning level changes this chat in place and keeps the picker open. The Agent and overrides travel together in `thread_set_overrides`. Send rebakes only if the selected Agent differs from the effective bake. The picker can save setup before the first message. The separate “Start new chat” action is available only when the chat has a handoff cutoff; under a turn it hands off from that turn. Read-only chats do not mount the composer. |
| Results provenance | Inert attribution from the producing conversation's retained definition, inside the producing-thread link. |
| Picker | Search and Agent rows on the left; the selected Agent’s details, models and reasoning on the right. Unavailable Agents can be inspected but not picked; Agents only other Agents call are left out. The selected Agent’s declared models carry their saved notes and default; other models are grouped separately, with experimental models under a disclosure. Favourites are account preferences and sort to the top of their lists without changing the selection. Pointing at a row doesn’t select it. The footer opens the import dialog. |
| Model and reasoning override | The chat keeps its model ID and requested reasoning separately from the Agent binding. The Agent endpoint reports the next turn's effective model and effort; the picker previews an unsettled pick from the command journal. An unavailable model stays selected but turns use the Agent's choice. The reasoning row shows that model's default from the Agent's saved model entries and applies the gateway's `resolveReasoning` using the ladder from `GET /api/models`. Choosing Default clears that override. A Save invalidates the bound Agent query but doesn't replace the chat's binding. The next turn and the reasoning row keep the saved entries from that binding until it refreshes. The swap preview sends an Agent selection only while its command is in flight; otherwise it reads the chat’s binding on the server, not the new catalog revision. The composer chip shows explicit overrides only. Subagents use their own Agent settings and the spawn's overrides, not the chat's. |
| Agents tab (sidebar) | One flat, searchable list of Agents and skills across project, account and built-in levels (no level headings or storage folder rows), with `Agents / Skills` filter pills (defaulting to `Agents`). Built-ins open read-only (`BuiltinAgentFileDialog`). Marks: jade dot for unsaved edits, amber warning (no strikethrough) for runnable last-good edits with errors, red error with strikethrough for unavailable/never-good items, and muted row for shadowed items. Collision metadata appears only when two rows share a name (file name, then `packageTitleOf`, then scope). Header offers `+` creation (`New Agent/skill in this project / all projects`) and `Save` / `Save all` plus a dirty-packages menu; removed packages stay reachable in a bottom pending-removal strip with `PackageSave`; row `...` offers `Open`, `Open folder` (shows the containing folder in Space files or, for all-projects items, the Agents tab’s folder view), `Package details` (`PackageDetailsDialog`), `Compare with upstream` / `Take upstream's` when an imported file differs from its upstream baseline (`upstream === "edited"`), and `Rename` / `Delete` for editable files. Imported and all-projects rows offer `Edit a copy` into the project; built-in General offers the same action in its row menu and read-only dialog. Deleting an import folder includes its unreferenced non-chosen dependencies in the same delete, with Undo. Removed imports show what still requires them. Footer links to Settings → Connections for MCP servers. |
| Import dialog | `AgentImportDialogHost` (dialog on wide screens, `PhoneSheet` on narrow screens or short touch screens), opened from "Import from GitHub" in the Agents tab’s + menu, "Import Agents and skills" in the Agent picker, and "Import it" on a `flow.dependency-missing` Save warning. Three steps: paste a GitHub URL (inspects on paste or Enter; offers "The writing pack" as a one-press shortcut; fetch failures render inline in plain words), review (skills first, unchecked items excluded, "Also brings" listing unresolved dependencies when present, collection switcher when a repository holds multiple plugins, "This project" / "All my projects", `field.restriction-lost` called out first, left-out files, grouped Save notes and already-taken names under "Details"), and result (`SaveResult` plus "Open" for the first imported file). Closing while an import is in flight does not cancel it; completion invalidates agent reads (`invalidateAgentReads`). |
| Open file of a level | `AgentFileState` adds the open file's findings to the toolbar, with a red chip for Errors, including on `mars.toml`. For a file edited from upstream (`upstream === "edited"`), `ImportedFileHeader` offers `Compare with upstream` and, if writable, `Take upstream's` in Fields and Markdown. Other files offer the same actions from `AgentFileState`. The actions collapse under `Upstream` on narrow screens. The package's Unsaved chip opens its changed files. Save is there too. |
| Applied draft, the AI's write | The Changes row an Apply took, and the chat's edits receipt, show the package's state and Save for each Agents package they landed in. |
| The AI's `save_agents` | The fold row says whether anything saved. The card after the turn (`AgentSavesReceipt`) uses the same result content as the writer's Save, with Undo when a revision was published. The model gets those facts in a normal tool result, so it can fix files and save again. |

Subagent chats keep the Agent selected by the spawn. The server rejects a replacement
Agent for a child, so the composer offers no Agent picker or swap preview there.

**Known creation window:** New-chat Send, fork and handoff can open a chat before the
server creates it. A setup pick in that window is ignored: `useSetThreadSetup` does
not write a command until the chat exists. Creation is tracked outside the command
driver, so `thread_set_overrides` cannot wait for creation by sharing a lane.

## Agent files

- Two reads: the catalog (`GET /api/agents`, saved versions only, winners, with a selection)
  feeds the picker; `GET /api/agents/files` gives every level's file with its verdict and each
  package's Save state, and feeds the tab, the notice and the Save chips.
  Built-ins are no documents: their text comes from `GET /api/agents/saved-file?level=builtin` and opens in
  a dialog, as an upload does, with the same state chip as an open file (`TroubleChip`).
- `useAgentFiles` keys on the documents both Agents trees list, so a file made, renamed or
  deleted asks again, after the tree rooms acknowledge their local updates. A text change of any Agents-level document, by any writer (the room, the
  AI, `./mf`), asks again too: the server sends the project an `agent-files-hint` 250ms after it
  (`agent-files-hints.ts`; `~/.mars/` to every project the writer has open), and
  `useProjectWake` re-reads the files and the picker’s catalog and the slash-skill lists. Without it a file's verdict was
  read once when the tree first listed it. A hint cancels a first read still in flight so that its
  answer cannot predate the text write. Until a new Agent or skill has a first Live text write,
  the files read shows the addition without diagnosing the empty room. Save still validates
  whatever text has reached the server, and a later edit that clears a file can show errors.
- A file made at an Agent or skill path (`agentsFileOf`), from New Agent, New skill or a plain
  New file, starts with `agentFileTemplate` (`writeFirstAgentText`). The template writes
  through the same code block as typing, not a new block with its own id. The name goes through Mars's own emitter (`rewriteBlock`, the browser
  build), so `123` and `[critic]` are quoted. The template must read with no Mars finding. It leaves `mode` out
  so the writer can start chats with the Agent and other Agents can spawn it when listed.
  New Agents start with a blank body; new skills keep their one-line prompt.
- The picker shows no level (Project, Yours, Built-in); rows that share a name add their file
  name as a quiet meta, and the detail shows the file's address.
- Copy spells the levels `.mars/` and `~/.mars/`. `areaOf` (`context-schemes.ts`) names a path of the writer's level
  `~/.mars/...` wherever a location is printed.

A definition reading uses the same one code block as Source. Mars gives the body boundary and
writes YAML values; the second parser supplies ranges only. Verify both the expected frontmatter
and the unchanged body before dispatch. For two keys, dispatch the later range first as two
single-step transactions in one Undo step: the Loro writer otherwise replaces the unchanged
text between the edits. A field control derives list changes and rebases text input against the
reading at dispatch, not the reading that first drew the control.

- **Definition editor (`definition/`):** An open Agent (`agents/<slug>.md`) or skill
  (`skills/<slug>/SKILL.md`) opens in structured fields by default (or raw Markdown via the toolbar
  `Markdown` toggle button, persisted as writer preference; see
  [state-machines.md](state-machines.md#definition-view-fields--source)). Structured fields fold
  `[0, bodyStart)` inside the editor (`frontmatter-fold`) and render controls in `EditorCanvas`'s
  `lead` slot above the live reading-typeface body: Name, Description, Role (`Primary` /
  `Subagent`, clearable via re-clicking the active option or its Clear button — neither selected means `mode` is unset so the Agent is in the chat picker
  and available to other Agents; switching to
  `Primary` or unset clears `user-invocable: false`), Models (`models` / lone `model`, resolved via `GET /api/models`'s `aliases`,
  keyed by name + occurrence), Reasoning (`effort`), Skills (`skills.load` / `skills.available`),
  Can call (`subagents`), Tools (`tools`), and **Also in this file** for unowned keys (inline-editable
  while preserving each value's type: strings and `null` via `useSyncedTextField`, numbers as finite
  numbers, booleans via switch, complex values via Markdown; plus adding new string keys and removing
  keys). Skills show
  Name, Description, `model-invocable`, `user-invocable`, and **Also in this file**. Server
  findings anchor to row/token identities when a findings batch arrives; unaddressable YAML writes
  offer **Edit in Markdown** on that row; remote edits flash affected rows with the agent
  highlight; and jumps into `[0, bodyStart)` scroll to and focus the matching row. On narrow or
  touch viewports (`usePhoneSheet`), menus and pickers open as `PhoneSheet`.

## Diff since the last save or upstream

- `PackageChanges` is the one list of a package's files added, changed and deleted since its last
  save (`AgentPackageStatus.changes`): an open file's `Unsaved` opens it, and elsewhere a count
  does. If only Errors keep the package Unsaved, the label has no diff to open; the editor's
  error chip shows the findings. Each file in the list opens
  `SavedDiffDialog`: by default (`compareWith = "saved"`), it compares the saved text
  (`GET /api/agents/saved-file`, keyed by the package's latest Save, which never changes) against
  the document's text now (the context read), two columns from `sm` up and stacked below it.
  With `compareWith = "upstream"`, `SavedDiffDialog` reads `GET /api/agents/upstream-file` and
  labels the left side `Upstream` (with version or short commit when available) against `Current`.
  An added file shows only the new side, a deleted one only the left side. Stacked changed lines
  each name their side; colour is not the only cue.
- The line diff is `diffKeys` over lines, and a paired changed line marks its words with
  `wordDiff`, both from `@meridian/agent-edit/diff` (`saved-diff.ts`). Unchanged stretches fold
  to three lines of context each side.
- `useTakeUpstreamFile` (`take-upstream-file.ts`) fetches `GET /api/agents/upstream-file` and
  replaces an existing document after its first server sync through `session.replaceCodeText`
  (recorded in the document's
  `UndoHistory` so editor Undo takes it back), or recreates a deleted upstream file with
  `makeLevelFile` + `writeFirstText`. The editor, sidebar and dialog share one pending action
  per file.

## Package update

- `PackageDetailsDialog` offers `Update` for any import package (when `import.toml` has
  `flow.import-record-unreadable`, clicking `Update` opens `import.toml` instead of calling the
  server; duplicate imports have no Update). Results render in place via `UpdateResult` ("Up to
  date", per-package updated/added/deleted lists, "Kept your edit" with Open and Compare links,
  "Upstream removed this", and plain errors).
- `UndoUpdate` uses `RowWord` (matching `UndoSave`) and appears inline beside an updated result
  and in the dialog footer whenever `status.import.undoable` is true (surviving reloads).
- Deleted upstream paths (`status.import.deleted`) appear in `PackageDetailsDialog` with a
  `Take upstream's` restore action per file.
- Update and Undo state lives per package in `package-update.ts` outside the dialog mount; see
  [state-machines.md](state-machines.md#package-update).

## Save

- The server's Inspect route reviews a GitHub commit against the chosen destination without writing files. Import of that
  pin writes to the chosen live level and returns one Save outcome per imported package.
  The files query includes a package's live `import.toml` summary, or null for a package with
  no readable record. Use that summary rather than inferring a GitHub source from the folder.

- A package is a level's own files (folder `""`) or one import (`packages/<name>/`). Edits land
  in files at once. Its Save state compares raw files to the saved revision and comes only from
  the files query. A rejected edit stays Unsaved; the previous usable revision of that file stays
  in use, if it has one. Only Errors stop a file from saving. Warnings, such as a model list
  that falls through to Flow's default or `save_agents` without document edit access, appear in the editor and
  the Save result. "Unavailable" describes runtime problems, not a rejected edit.
- `PackageSave` is the same action on every surface. It stays available while there are changes,
  even with Errors or a partial result. The result chip takes the place of the changed-file
  count to leave room for the package name. It opens `SaveResult`: saved files (a count with a
  disclosure above eight changes), files not
  saved with linked Errors and whether their previous version stays in use, then missing-dependency
  Warnings (`flow.dependency-missing`) first with an "Import it" action when the manifest names a
  GitHub URL, then other Warnings grouped
  by displayed sentence within each package with links to the affected files, and renames. An Error
  or single-file Warning puts the file link above the finding. The
  open file’s chip stays per file. A response can say nothing saved without treating the request
  as failed. Only a request that got no usable answer offers Retry. See
  [state-machines.md](state-machines.md).
- Name warnings come from the project catalog, even for an Agent under `~/.mars/`.
  The file's notes show warnings for its edits and label any separate warning for the saved version.
- The Save word follows the current files; its Undo is separate and stays after typing or a hand
  revert, until another Save supersedes it. `UndoSave` uses the shared `RowWord` action on the
  toolbar, sidebar and AI receipt. The files query names the undoable Save; reload preserves
  the offer. Old receipts show Undone when the latest row undid them, otherwise Unchanged with
  the later-Save explanation. Only pending requests and retryable failures live in memory.
- A saved removal stays in package status so its Undo survives reload too. The sidebar shows
  the missing import while its removal is unsaved or its saved removal can be undone; it does
  not keep a separate list of removed packages in tab memory. The projected tree overrides a
  stale removal verdict when Undo puts the files back before the server read catches up.
- Undo puts the package back on the version before and restores its files by a three-way
  merge, so an edit made since is kept: the package then reads Saved, or Unsaved when such an
  edit survives.
- Save and Undo read the files, catalog and slash-skill lists again (`invalidateAgentReads`), as an
  acknowledged edit of an open Agent file does.
