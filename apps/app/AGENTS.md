# @meridian/app

Terms: [Flow glossary](../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [authenticated route](src/routes/_authenticated.tsx)
- [`AccountComposition`](src/client/account/account-composition.tsx)
- [list rows](src/components/ui/list-row.tsx)
- [picker behavior](src/components/ui/picker.tsx)
- [`IconButton`](src/components/ui/icon-button.tsx)
- [`CopyableBlock`](src/components/app/CopyableBlock.tsx)
- [`notifyFailure`](src/components/app/failure-toast.tsx)
- [`EditorNoticePill`](src/features/editor/chrome/EditorNotice.tsx)
- [`defaultErrorComponent`](src/router.tsx)

The authenticated writing workspace: a thin React/TanStack Start shell over
client contracts, stores and server-owned runtime behavior.

- Navigate first once a public address exists. Where only the server can assign
  the address, wait for it until a real neutral pending destination exists; don't
  mount a fabricated route to navigate early.
- Only a request to change the sidebar changes its Work, version, or section; see the [project shell](src/features/project/.context/CONTEXT.md).
- New persistent state picks a tier before it ships ([state tiers][state-tiers]).
- Choose a command's lifecycle before wiring it ([writer commands][commands]).
  A command the server may not have received is a kind on the command driver
  ([`src/client/commands/`](src/client/commands/), `@meridian/command-driver`), as Work commands and renames are: the
  driver delivers it, the domain projects its unsettled records over its own data. The
  actions not moved yet are listed in [a command that may have landed][may-have-landed].
- Keep the [authenticated route](src/routes/_authenticated.tsx) provider tree,
  [`AccountComposition`](src/client/account/account-composition.tsx), unconditional. Gating a provider by
  pathname drops `ThreadStoreProvider` during transitions.
- When a shadcn primitive fits, adopt or extend its API in [`src/components/ui/`](src/components/ui/) and
  keep any deviation local. Product-specific density stays at the usage site
  until it recurs.
- A new line the writer clicks in a list is a [`ListRow`](src/components/ui/list-row.tsx): it
  owns height, fills, focus ring, the current look and the leading `icon` slot, and its list
  owns the inset. The line that stands in for the rows (loading, empty, no matches) is
  `ListLine` beside it, inside the same inset. Drop handlers go through `frameProps`, actions through `menu`,
  rename in place through `ListRowField`.
- A new list the writer picks one thing from (a Work, an Agent, a chat) is built from
  [`Picker`](src/components/ui/picker.tsx), which owns its keys and ARIA; its rows are
  `<li><ListRow density="menu" /></li>`. A menu of actions
  stays a Radix `DropdownMenu`.
- A value the writer copies out (a command, prompt, URL, one-time link) is a
  [`CopyableBlock`](src/components/app/CopyableBlock.tsx); a lone Copy control is `CopyIconButton`
  beside it. Both keep Copy a 24px icon on a 24px first line, so it never hangs across two lines,
  and the text never runs under it. Chat code blocks and editor fences float their action pills
  inside the top-right corner on hover and focus.
- A 24px control in a toolbar, identity row or review dock is [`Button`](src/components/ui/button.tsx)
  `size="xs"` (`quiet` for a bare control, `IconButton` when icon-only), a filled pill the writer
  clicks is [`Chip`](src/components/ui/chip.tsx) `interactive`, and the rule between control groups is
  [`ToolbarDivider`](src/components/ui/toolbar-divider.tsx); don't restate their height, radius or states.
- Icon-only controls use `IconButton`'s tooltip. A tooltip shouldn't overlap the
  content its button acts on, so the action row under a turn opens its tooltips below the row.

## Writer-facing screens

- Copy writers see is US English ("favorite", "color", "canceled"); identifiers and wire values keep
  their names (the `cancelled` status shows as "Stopped"), and dates and numbers format with `i18n.locale`
  from `@/lib/i18n`, never the browser's locale (`undefined`), so every screen formats alike.
- Write copy inline with Lingui macros, with generated ids (a hand-written id shows as itself in
  Chinese), and leave `src/locales/` alone: a feature branch never runs extract, so parallel
  branches don't conflict. Translation is its own pass ([locale guide](src/locales/README.md)).
- Separate adjacent facts with layout, typography, sentences, or parentheses, not
  metadata-style `·`, `•`, `—`, or `|` ([copy and feedback][copy-and-feedback]).
- A row or menu shows only the actions that can succeed now; a fixed toolbar
  grays one instead, with the reason on hover. Feedback doesn't push content down
  ([copy and feedback][copy-and-feedback]).
- Controls keep their size and position across interactions: hover, focus, active/selected states,
  loading spinners, copy confirmations, and inline renames must not shift siblings or change
  height or width (reserve borders with `transparent`, keep `font-medium` constant on auto-width
  pills/tabs, overlay spinners or alternate labels in a shared `grid` cell, and wrap inline
  renames in `ListRowField`).
- A pill (`notifyFailure`, `EditorNoticePill`) or an inline notice is one short line naming the failure's category,
  one wording per category: "Couldn't <verb>" for the writer's action (save, open, create, copy,
  apply, discard, undo, redo, restore, import, upload, download, log out), "Sign-in expired",
  "Can't drop here", "File too large", "Not an image". No cause, consequence or instruction:
  the cause goes to the console (`detail`), except a two-to-four-word `reason` where Retry would
  fail the same way ("Couldn't import" with "Too many imports"). No pill when the screen
  already shows the state, the thing settles by itself, or the writer has nothing to do about it.
  The only other pills are the editor's: "Copied" and "Downloaded" for a verb that leaves nothing
  on screen, and "Passage changed". For dropped typing, say "Couldn’t save". Don’t put the lost text or a Copy button in the pill. A drag hint at the pointer is not a pill: it says why that spot refuses
  ("Can't put that inside code"), so the writer can pick another.
- A route that fails to load shows [`LoadFailure`](src/components/app/LoadFailure.tsx) ("Couldn’t open this page", Retry, Reload page),
  the router's `defaultErrorComponent`; a route sets its own `errorComponent` only to name what
  failed in the title. A lazy surface (Settings body, document pane) uses `SurfaceLoadFailure` inside
  `SurfaceErrorBoundary` with the same Retry and Reload page actions so a chunk failure or render crash
  stays on the surface the writer opened.
- A list row is one line until it has something to say
  ([copy and feedback][copy-and-feedback]).

## Tests

- Keep a jsdom test only when its failure would mean lost or corrupted writer data, a race,
  wrong money, wrong access, a broken stored or wire format, or a named bug returning (editor
  document transforms, `EditorView.lifetime`, account-epoch cache isolation, unsent draft
  recovery). Do not add mock-heavy hook/component tests that assert spies or call counts;
  verify UI flows in a real browser with `agent-browser` instead.

Depth: [architecture and contracts](.context/CONTEXT.md),
[performance traps](.context/frontend-perf.md), and
[visual conventions](.context/visual-conventions.md).

[state-tiers]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/architecture/state-tier-contract.md
[commands]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/architecture/optimistic-commands.md
[copy-and-feedback]: https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/product/copy-and-feedback.md
[may-have-landed]: ../../.context/state-machines/command-that-may-have-landed.md
