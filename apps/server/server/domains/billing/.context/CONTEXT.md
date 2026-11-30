# domains/billing — Stripe gateway and FIFO credit ledger

Runtime owns model pricing and the fixed multiplier; billing receives metered
millicredits.

## Contracts

- `consume_credit_lots_fifo` is the idempotency authority for `usageEventId`;
  adapters return its persisted consumption group, never a locally generated
  identifier.
- The partial unique index on the deterministic free-tier key fences concurrent
  grants.
- Entitlement comes from unexpired lots: subscription first, otherwise free
  grant. `hasUnexpiredLot` checks expiry, not remaining balance, so a drained
  subscription lot still blocks the free grant.

## Stripe webhooks

Stripe owns payment truth. [Register the snapshot endpoint](../../../../../../docs/deploy/README.md#stripe-webhook)
for these events:

- `checkout.session.completed`, `checkout.session.async_payment_succeeded`
- `invoice.paid`, `customer.subscription.deleted`
- `refund.created`, `refund.updated`, `refund.failed`,
  `charge.refund.updated`, `charge.refunded`

`invoice.payment_failed` is optional; it makes no ledger change.

- Paid Checkout sessions (payment mode) and subscription invoices grant lots keyed by
  session ID or invoice line ID. Refunds use the same grant identity.
- Refund snapshots advance a record per Stripe refund ID: pending or requires action →
  succeeded → terminal (failed or canceled). A state can be skipped. A stale snapshot
  cannot undo a later status or erase a refund it did not see. Refund events supply their
  own snapshots; `charge.refunded` reads the paged refund list. Stripe lookups identify the
  payment and amount before the ledger takes its lock.
- The ledger takes the FIFO account lock, creates the lot if needed, records refund statuses,
  and adjusts credit in one transaction. A reader cannot see a full lot created by an
  already-refunded payment. The target is the original grant times the succeeded refund
  total divided by the persisted charged amount, rounded down once and capped at the grant.
  A refund only takes back unspent credit; a failed refund restores only the credit it no
  longer needs to withhold. Refund adjustments do not count as usage.
- `customer.subscription.deleted` records the subscription ID and Stripe end time, then
  caps every lot for that subscription at that time under the same account lock. A late
  invoice or refund-created lot uses that cap on insertion. No subscription lookup is
  needed; a different subscription's lots remain unchanged.
- A bad signature returns 400. A failed required Stripe lookup or ledger write returns
  500 for Stripe to retry; the failed delivery does not publish a partial ledger update.

Checkout and portal return URLs must be http(s) on `MERIDIAN_APP_ORIGIN` or the origin of
`WORKOS_REDIRECT_URI`, else 400 (`domain/return-urls.ts`); Stripe is given the parsed
`URL.href`. Production must set one of them; with neither set every checkout is refused.
