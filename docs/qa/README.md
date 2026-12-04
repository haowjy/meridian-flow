# Runtime probes

These recipes record setups that are hard to reach in ordinary use. They do not certify a commit.
Use an owned stack and database; discover the routes with `pnpm dev:urls`, pass `MF_SERVER_URL`
to `./mf` explicitly, and drive the app in a named `agent-browser` session. `./mf` checks
shared client and server behavior, not what the browser paints. Keep evidence in the active work item.

## Automated checks

`pnpm dev:infra` supplies local Postgres. `pnpm test:probes [name ...]` runs
[`tools/qa/probes/`](../../tools/qa/probes) with disposable databases; no stack, browser or
model is needed. See the [CI checks](../../tools/ci/README.md) for the boot and DB gates.

## Manual recipes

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
- [A removed document takes no model write](../../apps/server/server/domains/collab/.context/qa/document-existence-admission.md)
- [Kill or park a model edit without a live stack](../../apps/server/server/domains/collab/.context/qa/model-edit-crash.md)
- [Tree edits that race a namesake or another press](../../apps/server/server/domains/collab/.context/qa/model-move-delete.md)
- [Model Undo over retyped text](../../apps/server/server/domains/collab/.context/qa/model-revert.md)
- [Work draft races and restore](../../apps/server/server/domains/collab/.context/qa/work-drafts.md)
- [Room history compaction with lowered bounds](../../apps/server/server/domains/collab/rooms/.context/qa/history-compaction.md)
- [Agent level files at scale](../../apps/server/server/domains/context/.context/qa/agent-level-files.md)
- [Copy under concurrent source changes](../../apps/server/server/domains/context/.context/qa/copy-server.md)
- [Search at vault scale and after a write](../../apps/server/server/domains/context/.context/qa/grep.md)
- [Agent Save and spawned permission](../../apps/server/server/domains/packages/.context/qa/agents-through-mars.md)
- [Package fetch limits and offline installation](../../apps/server/server/domains/packages/.context/qa/package-fetch.md)
- [Durable questions](../../apps/server/server/domains/runtime/.context/qa/ask.md)
- [Model changes while a reply is running](../../apps/server/server/domains/runtime/.context/qa/model-agent-actions.md)
- [Inject model hints into an existing bake](../../apps/server/server/domains/runtime/.context/qa/model-hints.md)
- [Stage a runtime boundary on the mock stack](../../apps/server/server/domains/runtime/.context/qa/runtime-probes.md)
- [Trigger wrap-up without a live model](../../apps/server/server/domains/runtime/.context/qa/scratch-compaction.md)
- [Stop and hand-back probes](../../apps/server/server/domains/runtime/.context/qa/stop-and-hand-back.md)
- [Direct upload canary](../../apps/server/server/domains/storage/.context/qa/direct-put.md)
- [Mock pacing and startup defaults](../../apps/server/server/lib/gateway/.context/qa/mock-provider.md)
- [Signed-out redirects](../../apps/www/.context/qa/signed-out-redirects.md)
- [Drop a mention at a geometric boundary](mention-drop.md)
- [Dragging selected tree rows](row-drag.md)
- [Tree convergence across tabs](tree-sidebar.md)
- [Agent writes with an interleaved editor](../../packages/agent-edit/.context/qa/loro-write.md)
- [Seeded races across Draft, Live and Undo](../../packages/loro-prosemirror/.context/qa/block-changes-fuzz.md)
- [Round trip through the shape and the binding](../../packages/loro-prosemirror/.context/qa/round-trip.md)
- [Two editors exchanging delayed batches](../../packages/loro-prosemirror/.context/qa/two-editors.md)

## Change grouping corpus

Use the archived docs checkout's `archive/work/local-first-design/loro-build/gate/change-grouping/`
directory as `corpus`. No model call is needed.

```sh
pnpm --filter @meridian/agent-edit exec tsx .context/qa/change-grouping.probe.ts "$corpus/chapters" "$corpus/rewrites"
```

Compare the number and size of change groups for each rewrite, and watch `doubles alone`: applying
a group on its own should not show a sentence twice unless one input already did.

## Dev watcher: sibling installs

Count `startup.complete` in this running stack's logs. In a sibling worktree run `pnpm install`,
or hardlink a file from the pnpm store on the same filesystem and remove the link. Wait 10 s:
no new startup or Nitro rebuild. Editing a watched server file in this stack should still rebuild.

## Import

Use the [notes-folder fixtures](../../apps/server/server/domains/import/__fixtures__) for links
and properties. To interrupt upload at a known point, wrap `XMLHttpRequest.prototype.send` so
`POST …/imports/<id>/files` fails after N requests. Reload or Continue against the same import:

- Edit a received file and an awaiting file. The former keeps uploaded bytes and marks “Edited
  after upload”; the latter sends once and retains its “Changed” mark across retries. Repick a
  copy with later modified times and some paths missing, then return to the original folder:
  the missing paths may now send; already-received bytes must not.
- Fail `POST …/picked` once with 500 while a second batch sends. The batch finishes but the
  final batch waits for Retry. Repeat with 400: the report drops and upload completes. Suspend
  `File.arrayBuffer()` for one received file or `slice(0, 1)` for one awaiting file: at 30 s
  it counts as unreadable, and the upload lock and beforeunload hold must release.
- In two windows, keep A's sends slow and start B's `navigator.locks.query()` sampling at
  20 ms before A picks the folder. Use a document-start MutationObserver for B's card.
  `import-upload:<id>` must not lapse from first appearance until A settles. B never flashes
  Upload paused while A holds it. Close A: Continue appears within the next two-second refresh.
  Reload A mid-upload without another owner: its first render is Upload paused.
- Lose the create response and return an empty open list. Restore transport and Retry with the
  original ID; an unrelated 4xx must not discard the held selection. Race Stop vs reveal:
  no visible children before reveal, never a partial tree.
- Import a six-byte DOCX header, a 500-byte truncation of a valid DOCX, random bytes named
  `binary.md`, HTML, and invalid UTF-8. Distinguish retained files with exact extensions from
  good Markdown, DOCX and Chinese text documents. Seed a real document `binary` beside
  `binary.md` and check links bind to each separately.
- Reorder an existing child in one Knowledge folder to make it manual; leave an otherwise
  identical folder in default order. Import 100+ files and a nested folder into both:
  manual arrivals take ranks above the prior maximum, nested children start unranked, and
  default arrivals sort by name. Check exported order, not just pending placement.

For the large run generate 3,219 files and 1,207 folders with
`bun apps/server/scripts/build-import-performance-fixture.ts <output-dir>`. Use the real browser
organizer. Time selection → organizing (<60 s), organizing → all prepared (<5 s), and
all prepared → `revealed_at` (<300 ms) separately. Record batch count and unrelated-route p95.

## Project export

Seed links across Manuscript and Knowledge, case-only sibling names, a binary image, two Works
with Scratch and Uploads, and one No Work chat with Scratch. Seed
`documents.metadata.properties` as `{"format":"yaml","text":"..."}`.
Preview and then delete a disposable document or Work before downloading. The ZIP must omit
the deletion and its marker must count actual entries, not preview promises. Compare the image
SHA-256, default vs opt-in Works, and relative links after extracting; look for an in-flight
move only once per path.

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
