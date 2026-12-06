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
  press-command->>tree-half: 3. copy pending records into Live
  press-command->>text-half: 4. copy selected changes into Live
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

1. Register editor steps at action time, ahead of future typing. Queue the [press](../draft-review-app.md#press-request) on each affected draft lane.
2. Wait for this tab’s scoped acknowledgements; the [server](../draft-review-press.md#press-command) then flushes eligible forks before deciding.
3. Settle the [tree half](../draft-review-press.md#tree-half). A comment anchor needs its comment file to land.
4. Apply text from the current pending fork changes. Discard imports a trashed create’s fork in that transaction.
5. Commit the [receipts](../draft-review-press.md#press-records) with the writes.
6. Report skipped Spaces. Publish committed changes only after the transaction.
7. The editor and notice share one [Undo entry](../draft-review-app.md#press-entry).
8. Both surfaces reverse the same press, not copies of it.
9. Undo names the press ID and queues behind that press.
10. Decide Undo from the original result and current access.
11. Reverse receipt effects without replacing later typing.
12. Reopen discarded records or withdraw the copied Live records; don’t reconstruct a prior tree.
13. Report taken-back effects separately from lists that could not be reached.
14. Tabs follow a withdrawn open document into its draft. Editor Redo presses again. See [Undo conditions](../../../apps/app/src/features/draft-review/.context/state-machines.md#a-presss-undo).
