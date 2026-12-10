# Pane state machine: what main and the side show

Terms: [Flow glossary](../../../../../../.context/glossary.md) and [product vocabulary](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/vocab.md).

## Start here

- [pane ownership](../DesktopProject.tsx)
- [stable grid placement](../layout/SlotGrid.tsx)
- [main tabs](../shell/MainTabStrip.tsx)
- [side picker](../side/DocumentChoices.tsx)

Where an item opens and what each pane shows (product rules:
[Opening Documents](https://github.com/haowjy/meridian-flow-docs/blob/main/kb/wiki/documents/opening-documents.md)).
Update the rules and diagrams with placement code.

## State

- **main**: an item, or one of its kind's empty pages: in Write, Recently opened (the editor with
  no document); in Chat, the new-chat composer, which is also the project's home, or Recent chats.
- **side**: an item of the **other** kind from main, or its empty state. Beside a document the side
  holds a chat (empty: a new chat's composer); beside a chat it holds a document (empty: the
  document list). Main's kind is never in the side: no two chats, no two documents on screen.
- **slots**: one per kind, the last item of that kind on screen in either pane, or none. Main's
  arrival writes its kind's slot (none on an empty page); a pick or link into the side writes the other. **The side shows the slot of the kind
  main is not.** That is the whole of "the side takes what main left": a change of kind needs no
  swap step, because the slot of the kind main left already holds main's last item. The document
  slot also holds the side panel's Back/Forward history (Back persists for the session; Forward stays
  in memory).
- **current document**, **current chat**: the last item of each kind main showed, which is each
  lane's selected tab. A slot is not a current item: the side's pick fills a slot, not a lane.
- **mode** (Write | Chat) is not stored: it is the kind of main's item. Main keeps tabs per kind
  (two lanes); the band draws the mode's lane.

## Opening an item

`openMain(X)`:

1. Same kind as main: X replaces main. The side is untouched.
2. Other kind: the panes swap kinds. The side takes what main showed (an empty editor page leaves
   the side empty), then main shows X.
3. X becomes the current item of its kind (its lane's selected tab) and fills that kind's slot.

`openSide(X)`: X is the other kind from main; it fills its kind's slot, which the side shows. The side's picker offers only the
other kind.

```mermaid
flowchart TD
  pick([Writer picks X]) --> where{Where?}
  where -->|Left sidebar| om[openMain X]
  where -->|Write or Chat switch to kind k| cur[X = slot of k, else current of k, else empty page of k] --> om
  where -->|Inside a pane, or the side picker| inPane{Same kind as main?}
  inPane -->|yes| om
  inPane -->|no| os[openSide X]
  om --> kind{Same kind as main?}
  kind -->|yes| rep[main := X; side stays]
  kind -->|no| swap[side := main; main := X]
  rep --> setcur[current and slot of X's kind := X]
  swap --> setcur
  setcur --> done([done])
  os --> sideset[side := X] --> done
```

In one line: **main's kind opens in main, the other kind opens beside, and the left sidebar always
opens in main.** A chat's upload is no pane's: it opens in the upload viewer from anywhere. Main and the side always hold different kinds, so from either pane this is the
same rule (`placeIn(kind, main)`); only the sidebar, outside every pane, opens in main without asking.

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
| Pick in the left sidebar | `openMain(X)` |
| Pick inside main or the side | main's kind: `openMain(X)`; the other kind: `openSide(X)` |
| Pick in the side's picker | `openSide(X)`; it lists only the other kind |
| Write or Chat switch to kind k | `openMain(slot of k ?? current of k ?? empty page of k)`: the panes swap kinds, the side's item first |
| Close main's tab | main shows the tab's opener if still open, else the next tab of its kind (right neighbor, then left), else its empty page (Recently opened; in Chat, the new-chat composer); the side stays |
| Back / Forward in main document toolbar (Write) | steps backward or forward through the document lane's navigation stack without closing tabs, skipping closed tabs |
| Back / Forward in the side document (Chat) | steps backward or forward through the side document slot's history list |
| Link or picker choice into the side document (Chat) | appends the document to the side history list and drops any forward entries (Browse files hides the document without clearing history) |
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
strictly for `×` close-tab return order. Closing or dropping an opener clears `opener` on its
remaining children so they become normal tabs. Separate from `opener`, the document lane keeps a
Back/Forward navigation stack (up to 50 entries; Back persists for the session, Forward stays in
memory) that steps between open tabs without closing them.

```mermaid
stateDiagram-v2
  direction LR
  empty: Empty (no entries)
  atEnd: At end (no forward)
  middle: In middle (has forward)
  empty --> atEnd: arrive at document tab
  atEnd --> atEnd: switch to different tab (pushes)
  atEnd --> middle: Back (steps without closing)
  middle --> middle: Back or Forward (skips closed tabs)
  middle --> atEnd: Forward to end, or switch tab (drops forward)
  atEnd --> empty: close all tabs
  middle --> empty: close all tabs
```

## Side document history

In Chat mode the side editor has no tabs, so the document slot keeps a Back/Forward history.
Back persists for the session and Forward stays in memory, matching main tabs. Navigating from
the middle drops forward entries; Browse files or a folder link hides the document without
clearing history so the next pick joins it. When Write mode's main pane arrives at a different
document (or Recently opened), the history resets.

```mermaid
stateDiagram-v2
  direction LR
  empty: Empty (no entries)
  atEnd: Showing at end (no forward)
  middle: Showing in middle (has forward)
  browsing: Browse files (hidden, history kept)
  empty --> atEnd: navigate or main arrives
  atEnd --> atEnd: navigate to new doc (appends)
  atEnd --> middle: Back
  middle --> middle: Back or Forward
  middle --> atEnd: Forward to end, or navigate (drops forward)
  atEnd --> browsing: Browse files or folder link
  middle --> browsing: Browse files or folder link
  browsing --> atEnd: pick doc (appends, drops forward)
  atEnd --> empty: main lands on Recently opened
  middle --> empty: main lands on Recently opened
  browsing --> empty: main lands on Recently opened
```
