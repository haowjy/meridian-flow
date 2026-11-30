# domains/billing — Stripe gateway and FIFO credit ledger

Runtime owns model pricing and the fixed multiplier; billing receives metered
millicredits.

## Contracts

- `BillingUsagePolicy.reserveModelCall` checks the balance less this process's in-flight
  holds and adds its own hold with no await between, so concurrent calls cannot each pass
  before any debit lands. The holds are in memory per server process, not in the ledger.
- `consume_credit_lots_fifo` is the idempotency authority for `usageEventId`;
  adapters return its persisted consumption group, never a locally generated
  identifier.
- The partial unique index on the deterministic free-tier key fences concurrent
  grants.
- Entitlement comes from unexpired lots: subscription first, otherwise free
  grant. `hasUnexpiredLot` checks expiry, not remaining balance, so a drained
  subscription lot still blocks the free grant.
