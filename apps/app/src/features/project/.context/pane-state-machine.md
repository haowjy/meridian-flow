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

- **main** holds one item (document or chat) or its kind's empty page. **side**
  holds an item of the **other** kind or its empty state: never two chats or two
  documents on screen, so one placement rule (same kind in main, other kind in
  side) lets links open beside without erasing the writer's place.
- **slots** remember the last item of each kind on screen in either pane; **the
  side shows the slot of the kind main is not**, so changing kind swaps panes
  without a separate swap step.
- **current document / current chat** is each lane's selected tab in main (a
  side pick fills a slot, not a lane). **mode** (`Write | Chat`) is derived from
  main's kind and not stored. A chat upload opens in the upload viewer from
  anywhere.

## Folder links

A folder is not an item that main can show.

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
| Pick in the left sidebar | Open in main: same kind replaces main (side stays); other kind moves main's item into the side and opens X in main. Updates current and slot for X's kind. |
| Pick inside main or the side | Same kind as main: open in main. Other kind: set that kind's slot (shown in the side). |
| Pick in the side's picker | Set the other kind's slot (picker lists only the other kind). |
| Write or Chat switch to kind `k` | Open `slot of k ?? current of k ?? empty page of k` in main (panes swap kinds, side's item first). |
| Close main's tab | Main shows the next tab of its kind, else its empty page; the side stays. |
| The band's recent door (clock) | Main shows its mode's recent page (Recently opened or Recent chats); mode and side stay. |
| List returns an open document from Live to its draft | The same pane keeps the document and shows the draft; main replaces its address with the draft item. Sidebar keeps its section, Work and version. |
| Delete or remove the side's item | The side shows its empty state. |
| A chat is deleted (here or in another window) | Its tab closes and the side lets go of it; main, if showing it, replaces with a new chat. The hint carries ids because a cached snapshot cannot detect deletion; Work delete and reconnect recheck owners. The in-process hub does not reach tabs on another instance until reconnect. |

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
