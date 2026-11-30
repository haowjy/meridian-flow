# Stripe refund status

Only Stripe can change a refund's status. The ledger keeps the furthest state
it has seen for each refund ID, so a later delivery may carry an earlier
state without changing the balance.

```mermaid
stateDiagram-v2
  [*] --> pending: pending or requires action
  [*] --> succeeded: succeeded arrived first
  [*] --> terminal: failure or cancellation arrived first
  pending --> succeeded: refund succeeded
  pending --> terminal: refund failed or was cancelled
  succeeded --> terminal: refund failed or was cancelled
```

Only `succeeded` contributes to the amount withheld from a lot. Ignoring
backwards transitions prevents an old success from withholding credit after
a failure restored it. A charge's refund list may omit a refund another
delivery already recorded; omission does not change its state. The state
write and an existing lot's credit adjustment take effect together. If no
lot exists yet, the paid event applies the stored refund when it creates the lot.
