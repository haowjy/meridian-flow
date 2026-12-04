# Stripe refund status

## Start here

- [holds and grants](../service.ts)
- [ledger contract](../domain/credit-ledger.ts)
- [plans and products](../domain/billing-config.ts)
- [refund and webhook grants](../domain/stripe-webhook-grants.ts)
- [Stripe boundary](../adapters/stripe/stripe-gateway.ts)

Stripe advances each refund, never a whole charge list at once. Older or missing snapshots cannot erase a recorded result.

```mermaid
stateDiagram-v2
  [*] --> pending: pending or requires action
  [*] --> succeeded: succeeded arrived first
  [*] --> terminal: failure or cancellation arrived first
  pending --> succeeded: refund succeeded
  pending --> terminal: refund failed or was cancelled
  succeeded --> terminal: refund failed or was cancelled
```

Only a succeeded refund withholds credit. Reconcile the state change and its lot together, or have a later grant apply the already-stored refund.
