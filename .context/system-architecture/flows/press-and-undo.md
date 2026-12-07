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
  controller->>press-request: queue Apply
  press-request->>press-command: POST /press after room acks
  press-command->>list-selection: plan lists and write keys
  press-command->>text-half: copy selected changes into Live
  press-command->>tree-half: copy pending records into Live
  press-command->>press-records: save what went through
  press-command-->>press-request: answer after commit
  press-request-->>controller: settle and refresh reads
  controller->>press-request: queue Undo of that press
  press-request->>press-command: POST /press/undo
  press-command->>press-records: read the original press
  press-command->>list-selection: plan Undo on affected lists
  press-command->>text-half: take back the text changes
  press-command->>tree-half: take back the tree records
  press-command-->>press-request: answer after commit
  press-request-->>controller: settle and refresh reads
```

1. Register editor steps at action time, ahead of future typing. Queue the [press](../draft-review-app.md#press-request) on each affected draft lane.
2. Wait for this tab’s scoped acknowledgements; the [server](../draft-review-press.md#press-command) then flushes eligible forks before deciding.
3. Settle the [tree half](../draft-review-press.md#tree-half) with text. Discard imports a trashed create’s fork in that transaction.
4. Commit the [receipts](../draft-review-press.md#press-records) with the writes.
5. Report skipped Spaces. Publish committed changes only after the transaction.
6. The editor and notice share one [Undo entry](../draft-review-app.md#press-entry).
7. Undo names the press ID and queues behind that press.
8. Decide Undo from the original result and current access.
9. Reverse receipt effects without replacing later typing.
10. Reopen discarded records or withdraw the copied Live records; don’t reconstruct a prior tree.
11. Report taken-back effects separately from lists that could not be reached.
12. Tabs follow a withdrawn open document into its draft. Editor Redo presses again. See [Undo conditions](../../../apps/app/src/features/draft-review/.context/state-machines.md#a-presss-undo).
