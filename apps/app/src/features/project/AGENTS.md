# Project workspace

Terms: [Flow glossary](../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [stable pane hosts](DesktopProject.tsx)
- [project presentation](ProjectView.tsx)
- [tab interaction](shell/MainTabStrip.tsx)
- [sidebar selection](shell/sidebar/SourcesBody.tsx)
- [chat Delete and Undo](shell/sidebar/ChatDeleteProvider.tsx)
- [recents admission](context/use-record-opened-document.ts)
- [project loader](../../routes/_authenticated/spaces/$projectId.tsx)
- [typed document addresses](../../lib/context-route.ts)

Composes the authenticated workspace. Chat, editor and context domain behavior stays in those
features.

- Route boundaries own destination state and typed navigation. Child surfaces don't write URLs.
- Desktop stateful surfaces stay mounted at one grid depth across destinations, so drafts, scroll
  and sessions survive: moving an item between main and the side changes its slot, not its host.
  Phone is a sibling shell and may mount only its active destination.
- Main shows what the address names (`resolveMainDocument`, shared with the phone). The side shows
  one item, always the other kind from main's. Where an item opens and what each pane shows after it follow
  [`.context/pane-state-machine.md`](.context/pane-state-machine.md): read it before changing pane
  placement, and change its rules and diagrams in the same commit.
- Project navigation never captures or repairs editor pixel scroll; the mounted reading-position
  hook owns it.
- Navigation and Work management never rebind a chat.
- Subagents are identities, not primary-list lookups.

## Child guides

- [`context/AGENTS.md`](context/AGENTS.md)
- [`mobile/AGENTS.md`](mobile/AGENTS.md)

Shell, routes and hydration: [`.context/CONTEXT.md`](.context/CONTEXT.md). Document lifecycle:
[`.context/editor-document-lifecycle.md`](.context/editor-document-lifecycle.md). When a view closes and when a local copy goes:
[`.context/resource-lifecycle-architecture.md`](.context/resource-lifecycle-architecture.md).
Phone: [`mobile/.context/CONTEXT.md`](mobile/.context/CONTEXT.md).
