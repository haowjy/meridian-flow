# Pane state machine: what main and the side show

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [pane ownership](../DesktopProject.tsx)
- [stable grid placement](../layout/SlotGrid.tsx)
- [main tabs](../shell/MainTabStrip.tsx)
- [side picker](../side/DocumentChoices.tsx)
- [document opener](../context/open-project-document.ts)
- [note popout](../note-popout/NotePopoutHost.tsx)

Where an item opens and what each pane shows (product rules:
[Opening Documents](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/opening-documents.md)).
Update the rules and diagrams with placement code.

## State

- **main**: an item, or one of its kind's empty pages: in Write, Recently opened (the editor with
  no document); in Chat, the new-chat composer, which is also the project's home, or Recent chats.
- **side**: an item of the **other** kind from main, or its empty state. Beside a document the side
  holds a chat (empty: a new chat's composer); beside a chat it holds a document (empty: the
  document list). Main's kind is never in the side: the two panes never hold two chats or two
  documents (a note can float over them in the note popout).
- **slots**: one per kind, the last item of that kind on screen in either pane, or none. Main's
  arrival writes its kind's slot (hiding the document slot on Recently opened without clearing
  history); a pick or link into the side writes the other. **The side shows the slot of the kind
  main is not.** That is the whole of "the side takes what main left": a change of kind needs no
  swap step, because the slot of the kind main left already holds main's last item. The document
  slot also holds the project's shared Back/Forward document history (up to 50 entries; Back
  persists for the session; Forward stays in memory), used by both Write mode's main pane and
  Chat mode's side panel.
- **current document**, **current chat**: the last item of each kind main showed, which is each
  lane's selected tab. A slot is not a current item: the side's pick fills a slot, not a lane.
- **mode** (Write | Chat) is not stored: it is the kind of main's item. Main keeps tabs per kind
  (two lanes); the band draws the mode's lane.
- **note popout**: one floating desktop overlay per project for `.context/` notes (`place="popout"`),
  portaled to `document.body` so it can be dragged over either sidebar and resized, minimized into
  the visible chapter's status pill, or detached into a bare window (Document Picture-in-Picture
  with popup fallback). Notes stay out of the editor margin and open in the popout instead of as
  tabs, unless the caller asks for `to: "main"` (sidebar), `background` (Cmd-click), `to: "editor"`
  ("Open in editor" from the popout), or a review target (an open carrying `draft.review`, such as
  from the draft change-review bar, which skips the popout so the review bar and diff UI can render
  in the editor pane: main in Write, side in Chat, or main when `to: "main"` is set).

## Opening an item

`openMain(X)`:

1. Same kind as main: X replaces main. The side is untouched.
2. Other kind: the panes swap kinds. The side takes what main showed (an empty editor page leaves
   the side empty), then main shows X.
3. X becomes the current item of its kind (its lane's selected tab) and fills that kind's slot.

`openSide(X)`: X is the other kind from main; it fills its kind's slot, which the side shows. The side's picker offers only the
other kind.

`openPopout(X)`: X is a `.context/` note opened from a pane or the popout on desktop (not sidebar,
not the side picker, not background, not `to: "editor"`, not a review target). It opens or focuses
X's tab in the project's floating note popout without changing main or the side.

All desktop document opens run through `ProjectDocumentNavigationAdapter.open` (`useOpenInEditor`)
in one order:

1. **identify** — checks replay standing (`in-trash` first so a stale caller row cannot outlive a
   delete), then locates the document in the live tree or chat uploads, waiting for readable
   standing/tree if still loading.
2. **trash or upload** (terminal) — a trashed document routes to the Trash page and stops; a
   non-editor upload opens the upload viewer dialog and stops.
3. **draft** — when scoped to a `draftId` (or when `identify` reports `gone` for a draft-only
   document), resolves the document's draft item in the Work's draft projection. If no draft item
   exists, a live document falls through to live and a `gone` document returns `refused: "gone"`.
4. **land** — chooses the destination in order: note popout (when eligible), else side pane via
   `placeIn` (unless `to: "main"` or `background`), else route main.

The sidebar and main's own controls (history, removal fallback, leaving Trash, `OnlyInDraft`) pass
`to: "main"` explicitly instead of inferring sidebar intent from a missing `PanePlaceContext`.

```mermaid
flowchart TD
  pick([Writer picks X]) --> where{Where?}
  where -->|"Left sidebar or to: main"| om[openMain X]
  where -->|Write or Chat switch to kind k| cur[X = slot of k, else current of k, else empty page of k] --> om
  where -->|Side picker| os[openSide X]
  where -->|Inside a pane or popout| note{"Note & eligible for popout?"}
  note -->|yes| op[openPopout X]
  note -->|no| inPane{Same kind as main?}
  inPane -->|yes| om
  inPane -->|no| os
  om --> kind{Same kind as main?}
  kind -->|yes| rep[main := X; side stays]
  kind -->|no| swap[side := main; main := X]
  rep --> setcur[current and slot of X's kind := X]
  swap --> setcur
  setcur --> done([done])
  os --> sideset[side := X] --> done
  op --> popset[popout := X] --> done
```

In one line: **notes from panes open in the floating popout, main's kind opens in main, the other
kind opens beside, and callers that mean main (the left sidebar and main's own controls) pass
`to: "main"` explicitly.** A chat's upload is no pane's: it opens in the upload viewer from anywhere.
Mounted-Space documents follow the same pane rule (`placeIn`) in Write and Chat rather than routing
directly to main.

## Folder links

A folder is not an item that main can show. On desktop in Chat, following a
folder link clears the side's document slot and opens the right panel's
document browser inside the folder. On desktop in Write, the link opens the
left sidebar, expands the folder and focuses its row. The desktop Trash
banner also uses the sidebar. On phone, all three open the navigation drawer
and reveal the folder without changing either slot.

```mermaid
flowchart TD
  link[Follow a folder link] --> shell{Shell}
  shell -->|Phone| drawer[Open navigation drawer and focus folder]
  shell -->|Desktop| mode{Main mode}
  mode -->|Chat| side[Clear document slot and browse folder in side]
  mode -->|Write or Trash banner| rail[Open left sidebar and focus folder]
```

## Events

| Event | Result |
|---|---|
| Pick in the left sidebar | `openMain(X)` (`to: "main"`, `clearPageVersion: true`; skips the note popout) |
| Pick a `.context/` note inside main, side, chat, or References | `openPopout(X)` on desktop (unless `background` or a `draft.review` target, which opens in main in Write or side in Chat); survives Write/Chat switches |
| "Open in editor" inside the note popout | opens X's currently displayed version and address (`useDocumentPaint`) with `to: "editor"` (`openMain(X)` in Write, `openSide(X)` in Chat) and closes X in the popout once `openInEditor` returns `committed` (side placement applied, or main route applied and foreground draft editor mounted); on failure or a superseded open, X stays open in the popout |
| Pick a non-note document inside main or the side | main's kind: `openMain(X)`; the other kind: `openSide(X)` |
| Pick in the side's picker | `openSide(X)` directly (even for a note; it lists only the other kind and bypasses the popout) |
| Write or Chat switch to kind k | `openMain(slot of k ?? current of k ?? empty page of k)`: the panes swap kinds, the side's item first |
| Close main's tab | main shows the tab's opener if still open, else the next tab of its kind (right neighbor, then left), else its empty page (Recently opened; in Chat, the new-chat composer); the side stays |
| Back / Forward in main document toolbar (Write) | steps backward or forward through the shared document history without closing open tabs, reopening closed documents into main when needed |
| Back / Forward in the side document (Chat) | steps backward or forward through the same shared document history |
| Link, tab switch, or picker choice into a document (Write or Chat) | appends the document to the shared history and drops any forward entries; arriving at the current entry (e.g. Swap with main) preserves both Back and Forward; Browse files, folder links, and Recently opened hide the side document without clearing history |
| Cmd/Ctrl-click a document link in main | inserts the target tab in the background after the opener's existing children, keeping the current tab selected |
| The band's recent door (clock) | main shows its mode's recent page: Recently opened in Write, Recent chats in Chat; the mode and the side stay |
| The list returns an open document from Live to its draft | The same pane keeps the document and shows the draft; main replaces its address with the draft item. The sidebar keeps its section, Work and version. |
| Delete or remove the side's item | the side shows its empty state |
| A chat is deleted (here or in another window) | its tab closes and the side lets go of it; main, if it showed the chat, goes to a new chat (replace), in each window that learns of the delete. The hint carries ids because a cached snapshot cannot detect deletion; Work delete and reconnect recheck owners. The in-process hub does not reach tabs on another instance until they reconnect. |

Home is the new-chat composer: it suggests what to continue and documents to open beside it, and a
suggested document is the other kind, so it opens in the side.

## Modes

Two states, one per mode; the side always holds the other kind. Moves within a state (main replaced
by its own kind, the side replaced by its own kind) are left out.

```mermaid
stateDiagram-v2
  direction LR
  state "Write · side chat" as W
  state "Chat · side document" as C
  W --> C: open a chat in main (side takes main's document)
  C --> W: open a document in main (side takes main's chat)
```

Each mode's pages in main, the side left out. The door and the band's New reach a mode's empty
pages; picking a row opens an item, and closing main's last tab leaves for the first empty page.

```mermaid
stateDiagram-v2
  direction LR
  state Write {
    landing: Recently opened
    document: a document
    landing --> document: pick a row
    document --> document: the list returns it from Live to its draft
    document --> landing: door, or close the last tab
  }
  state Chat {
    composer: New chat
    recents: Recent chats
    thread: a chat
    composer --> thread: send
    recents --> thread: pick a row
    thread --> recents: door
    composer --> recents: door
    recents --> composer: New chat
    thread --> composer: New chat, or close the last tab
  }
```

## Tab lane

Each document tab carries at most one persisted `opener` key (the tab whose link opened it), used
strictly for `×` close-tab return order and Cmd/Ctrl-click background sibling placement. Closing or
dropping an opener clears `opener` on its remaining children so they become normal tabs.

## Document history

Each project keeps one shared 50-entry Back/Forward document history on the document slot, used by
both Write mode's main pane and Chat mode's side panel. Back persists for the session and Forward
stays in memory. Navigating to a different document from either pane appends to the history and
drops forward entries; arriving at the current entry (such as Swap with main or completing a
Back/Forward step) leaves both Back and Forward intact. Browse files, a folder link in Chat, or
landing on Recently opened hides the side document without clearing history so the next pick
continues it.

```mermaid
stateDiagram-v2
  direction LR
  empty: Empty (no entries)
  atEnd: Showing at end (no forward)
  middle: Showing in middle (has forward)
  hidden: Hidden (Browse files or Recently opened, history kept)
  empty --> atEnd: open doc in main or side
  atEnd --> atEnd: navigate to new doc (appends)
  atEnd --> middle: Back (main or side)
  middle --> middle: Back or Forward (main or side)
  middle --> atEnd: Forward to end, or navigate to new doc (drops forward)
  atEnd --> hidden: Browse files, folder link, or Recently opened
  middle --> hidden: Browse files, folder link, or Recently opened
  hidden --> atEnd: open doc in main or side
```
