# Pane state machine: what main and the side show

The owner's rules for where an item opens and what each pane shows after it (2026-11-12). This is
the source of truth for pane placement. **Changing how main or the side picks its item means
changing this page in the same commit:** the rules, the tables and the diagrams together. A
placement rule in code that this page doesn't state is a bug in one of the two.

Status: current. The code implements this page: `useMainArrival` writes the slots and main's tabs,
`place(item)` is the one placement command, and the Write | Chat switch opens the slot of its
kind in main (`shell/MainModeSwitch.tsx`). Every swap, whatever opened it (the switch, Swap with main in the side header or Open in main on the phone, a pick or a link), glides in one place: `layout/SlotGrid.tsx` animates any host whose slot changed. Where this page and the
code disagree, one of them is a bug.

## State

- **main**: an item, or one of its kind's empty pages: in Write, Recently opened (the editor with
  no document); in Chat, the new-chat composer, which is also the project's home, or Recent chats.
- **side**: an item of the **other** kind from main, or its empty state. Beside a document the side
  holds a chat (empty: a new chat's composer); beside a chat it holds a document (empty: the
  document list). Main's kind is never in the side: no two chats, no two documents on screen.
- **slots**: one per kind, the last item of that kind on screen in either pane, or none. Main's
  arrival writes its kind's slot (none on an empty page); a pick or link into the side writes the other. **The side shows the slot of the kind
  main is not.** That is the whole of "the side takes what main left": a change of kind needs no
  swap step, because the slot of the kind main left already holds main's last item.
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
| Close main's tab | main shows the next tab of its kind, else its empty page (Recently opened; in Chat, the new-chat composer); the side stays |
| The band's recent door (clock) | main shows its mode's recent page: Recently opened in Write, Recent chats in Chat; the mode and the side stay |
| The list returns an open document from Live to its draft | The same pane keeps the document and shows the draft; main replaces its address with the draft item. The sidebar keeps its section, Work and version. |
| Delete or remove the side's item | the side shows its empty state |
| A chat is deleted (here or in another window) | its tab closes and the side lets go of it; main, if it showed the chat, goes to a new chat (replace), the same in every window; a chat delete's `project-chats-hint` names the chat ids, so those go with no request (the snapshot of a shown chat is cached and learns of nothing); a Work delete (ids unknown) and a project-channel reconnect (hints may be lost) send `recheckTabs`, and mount does the same, each running the owner-gate probe over every chat tab as one batch. Ordinary lifecycle hints and a restore leave tabs alone. The hub is in process: with several server instances a delete's hint reaches only windows on the same instance until their next reconnect; nothing polls |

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

## Example

| Step | main | side |
|---|---|---|
| Start | ch1 | chat1 |
| Open ch2 from the left sidebar | ch2 | chat1 |
| Open chat2 from the left sidebar | chat2 | ch2 |
| Press Write | ch2 | chat2 |
| Chapter link inside the side's chat2 | ch5 | chat2 |
| Chat link inside main's ch5 | ch5 | chat3 |
