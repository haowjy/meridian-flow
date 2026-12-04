# QA checks

Run repeatable checks with `pnpm test:probes <name>` from the repo root. The
[probe folders](../../tools/qa/probes) are the command names. Start local
Postgres with `pnpm dev:infra` for database probes. With no names, the runner
selects only the baseline DB probes. `--all` adds opt-in probes; it skips probes
that require a stack or external endpoint when they are not configured. A named
probe fails with setup instructions instead of skipping. Scope arguments to one probe with
`--`, for example `pnpm test:probes block-changes-fuzz -- --seed 85`.

Seed browser state with `./mf seed tools/mf/fixtures/<scenario>.json --json`.
Use an owned stack (`LIVE_TEST_MODEL= MODEL_PROVIDER=mock pnpm dev`) and discover
its addresses with `pnpm dev:urls`. Use a named browser session, and keep evidence
in the work item. A CLI result does not show what the browser paints.

## Browser notes

- [Browser memory across a reload](../../apps/app/.context/qa/browser-state-envelopes.md)
- [Clicks outside the text](../../apps/app/src/core/editor/.context/qa/presses.md)
- [Races in dragging selected text](../../apps/app/src/core/editor/.context/qa/selection-drag.md)
- [Close a document with edits still offline](../../apps/app/src/core/editor/.context/qa/unsent-edits-session-hold.md)
- [Seed grouped Agent Save findings](../../apps/app/src/features/agents/.context/qa/save-findings.md)
- [Native file drops on chat](../../apps/app/src/features/chat/.context/qa/chat-file-drop.md)
- [Chat Files across a fork](../../apps/app/src/features/chat/.context/qa/chat-files.md)
- [Streaming Markdown paint](../../apps/app/src/features/chat/.context/qa/chat-markdown.md)
- [Rebind and replay a live chat](../../apps/app/src/features/chat/.context/qa/chat-session.md)
- [Submission failure windows](../../apps/app/src/features/chat/.context/qa/chat-submissions.md)
- [Inject chat failures without stopping the feed](../../apps/app/src/features/chat/.context/qa/failure-cards.md)
- [Queue timing and lost responses](../../apps/app/src/features/chat/.context/qa/queue-controls.md)
- [Saved messages waiting for usage](../../apps/app/src/features/chat/.context/qa/usage-waiting.md)
- [Writer typing while the AI rewrites](../../apps/app/src/features/draft-review/.context/qa/871-cells.md)
- [Seed a schema fence without changing a document](../../apps/app/src/features/editor/.context/qa/editor-notices.md)
- [Folder mention identity without a loaded tree](../../apps/app/src/features/links/.context/qa/folder-mentions.md)
- [Reload during document adoption](../../apps/app/src/features/project/.context/qa/document-adoption-reload.md)
- [Document open under delayed binding](../../apps/app/src/features/project/.context/qa/document-open.md)
- [Files outside the browser's image support](../../apps/app/src/features/project/.context/qa/file-display.md)
- [Project shell under held requests](../../apps/app/src/features/project/.context/qa/project-chrome-manual.md)
- [Copy while source rooms are behind](../../apps/app/src/features/project/context/.context/qa/copy-browser.md)
- [Drag a draft source while its identity changes](../../apps/app/src/features/project/context/.context/qa/drag-sources.md)
- [Trash an open document](../../apps/server/server/domains/collab/.context/qa/document-existence-admission.md)
- [Apply a draft move while Apply text is waiting](../../apps/server/server/domains/collab/.context/qa/model-move-delete.md)
- [Model Undo over retyped text](../../apps/server/server/domains/collab/.context/qa/model-revert.md)
- [Work draft races and restore](../../apps/server/server/domains/collab/.context/qa/work-drafts.md)
- [Offline Agent package installation](../../apps/server/server/domains/packages/.context/qa/package-fetch.md)
- [Durable questions](../../apps/server/server/domains/runtime/.context/qa/ask.md)
- [Stop and hand-back probes](../../apps/server/server/domains/runtime/.context/qa/stop-and-hand-back.md)
- [Cross-origin file upload](../../apps/server/server/domains/storage/.context/qa/direct-put.md)
- [Stop a paced mock reply](../../apps/server/server/lib/gateway/.context/qa/mock-provider.md)
- [Signed-out redirects](../../apps/www/.context/qa/signed-out-redirects.md)
- [Drop a mention at a geometric boundary](../../apps/app/src/core/editor/.context/qa/mention-drop.md)
- [Dragging selected tree rows](../../apps/app/src/features/project/context/.context/qa/row-drag.md)
- [Tree convergence across tabs](../../apps/app/src/features/project/.context/qa/tree-sidebar.md)

- [Import, interruptions, and Continue](../../apps/app/src/features/import/.context/qa/import.md)
- [Export after a change to the previewed project](../../apps/server/server/domains/export/.context/qa/project-export.md)

## Before you call it a defect

Three harness artifacts have produced false defects. Rule them out first.

- **Persistence.** Before judging whether an edit saved, wait until the
  server route's `/readyz` returns 200 and the browser's authenticated
  `/ws/loro` WebSocket upgrades with 101 (CDP `Network.webSocket*` events).
  Read the result back with `./mf doc read <uri>` or a fresh browser profile,
  never the browser that made the edit: its IndexedDB shows the edit whether or
  not the server has it. A stack restarted after a port collision is the usual
  cause.
- **Scripted copy.** After a scripted selection (`locator.selectText()`), wait
  about 100 ms before Ctrl+C so ProseMirror's selection catches up. Otherwise
  the editor's copy handler sees an empty selection and Chromium does a native
  copy, which carries none of the app's clipboard data. Assert the holder
  document's URI before testing copy and paste between documents.
- **Offline emulation.** Attaching and then detaching a temporary CDP session
  (for example, one opened only for `Page.captureScreenshot`) flips
  `navigator.onLine` and TanStack's `onlineManager` back to true, while
  `Network.emulateNetworkConditions` on the owning session keeps the transport
  offline. The app then sends commands it should have refused, and they fail
  at the transport. During an offline window, take screenshots through the
  owning page or session (`page.screenshot()`), never a new target session.
  Log both `navigator.onLine` and `onlineManager.isOnline()` (from the loaded
  app module) right before every command, and treat transport reachability as
  a separate fact.
