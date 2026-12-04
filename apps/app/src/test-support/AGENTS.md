# test-support

Terms: [Flow glossary](../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [one-writer editor](standalone-editor.ts)
- [peer editing](collab-editors.ts)
- [mounted editor fixture](editor-shell.tsx)
- [session disposal](editor-sessions.ts)

Shared fixtures for app tests. A fixture used by one suite belongs with that suite.

Use the smallest real tier:

- `standalone-editor.ts` is the default for one writer and node-position queries.
- `collab-editors.ts` is for peer writes: two editors on two `RoomDocs`, synced through the
  binding's `importRemoteUpdate`. A remote rebuild isn't reproduced by hand-built transactions.
- Review-scope fixtures use real presented review, Chat and Work scopes with
  instance-owned network and account seams. Dispose them after render, and don't run
  them concurrently unless each owns its dependencies.
- Session and editor-shell fixtures need explicit disposal after unmount. Mounted
  editor panes use `EditorSurfaceFrame`, because measured chrome and clipping depend on
  its positioned, overflow boundary; a fake stable-layout marker isn't equivalent.
- Browser-only visibility, measured geometry and clipping belong in a real browser
  probe, not jsdom. There is no React-root test tier: project chrome is checked by
  [`apps/app/src/features/project/.context/qa/project-chrome-manual.md`](../features/project/.context/qa/project-chrome-manual.md).

Shuffle touched suites with multiple seeds. Reset module-level state through
instance-owned fixtures, keep waits clock-driven, and fix fixture warnings instead of
silencing them.
