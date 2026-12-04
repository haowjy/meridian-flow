# One press and its Undo

The writer applies a draft with text and a tree change, then clicks Undo on the result. Both commands settle on the server; a single browser history entry connects them.

```mermaid
sequenceDiagram
  participant controller as Review controls
  participant press-request as Command driver
  participant press-command as Press server
  participant list-selection as Press planner
  participant text-half as Text half
  participant tree-half as Tree half
  participant press-records as Press records
  controller->>press-request: 1. queue Apply
  press-request->>press-command: 2. POST /press after room acks
  press-command->>list-selection: plan lists and write keys
  press-command->>text-half: 3. copy selected changes into Live
  press-command->>tree-half: 4. copy pending records into Live
  press-command->>press-records: 5. save what went through
  press-command-->>press-request: 6. answer after commit
  press-request-->>controller: 7. settle and refresh reads
  controller->>press-request: 8. queue Undo of that press
  press-request->>press-command: 9. POST /press/undo
  press-command->>press-records: 10. read the original press
  press-command->>list-selection: plan Undo on affected lists
  press-command->>text-half: 11. take back the text changes
  press-command->>tree-half: 12. take back the tree records
  press-command-->>press-request: 13. answer after commit
  press-request-->>controller: 14. settle and refresh reads
```

1. [Review controls](../draft-review-app.md#controller) build Apply from the scope and any selected list and register editor steps for affected open documents. The [driver](../draft-review-app.md#press-request) queues the command on each affected draft's lane.
2. After the scoped room acknowledgements, the driver sends `POST /api/projects/:projectId/press`. The [server](../draft-review-press.md#press-command) flushes loaded forks and plans the lists, drafts and keys once before the command transaction.
3. The [text half](../draft-review-press.md#text-half) runs `applyBlocks` and commits the Live and fork room changes.
4. The [tree half](../draft-review-press.md#tree-half) copies eligible tree records into Live. Discard clears ordinary text overrides. For a create headed to Trash, the tree lands and deletes the node, then the press imports the fork in the same transaction.
5. The command saves [press records](../draft-review-press.md#press-records) with the room and list writes.
6. The server returns the affected documents and tree items, and any skipped Spaces. After commit the rooms can publish their updates to connected tabs.
7. The controller refreshes draft reads and creates a [PressEntry](../draft-review-app.md#press-entry), sharing it with the editor and the result notice on the surface that started the press.
8. The notice's Undo calls that entry. Ctrl+Z in the editor can call the same entry.
9. The driver sends `POST /api/projects/:projectId/press/undo`, naming the original press ID, under the affected drafts' lanes.
10. The server loads the original result, plans the lists still available for Undo, and runs under their write keys.
11. The press reads its command’s `document_edits` receipt and reverses the room edits without replacing later typing.
12. The list takes back copied Live records or reopens discarded draft records, according to what the press did.
13. The server commits and returns what it took back, with any lists it skipped.
14. The browser refreshes and ends the entry and its history steps. Independently, each tab replays the list; if it has the withdrawn document open, it follows the document into its draft. A Redo from the editor presses again. See [A press's Undo](../../../apps/app/src/features/draft-review/.context/state-machines.md#a-presss-undo) for the history when a press takes nothing or the Undo never lands.
