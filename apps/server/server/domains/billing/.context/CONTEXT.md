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

- Only paid Checkout sessions (payment mode) and paid subscription invoices create
  lots. The lot stores its Stripe grant ID: the Checkout session ID or invoice line
  ID. A new invoice grant reads the credit binding on the Stripe Price named by
  that invoice line, even if the Price is no longer offered. Invoice replays and
  refunds do not read a Price or the current checkout catalog.
- Refund snapshots advance a record per Stripe refund ID: pending or requires action →
  succeeded → terminal (failed or canceled). A state can be skipped. A stale snapshot
  cannot undo a later status or erase a refund it did not see. Refund events supply their
  own snapshots; `charge.refunded` reads the paged refund list. Stripe lookups identify the
  payment and amount before the ledger takes its lock.
- Refund facts are keyed by refund ID and carry the Stripe grant ID even when no lot
  exists. Under the FIFO account lock, recording a refund reconciles an existing lot,
  and creating a lot reconciles any refunds already recorded, in the same commit.
  A reader never sees the full grant of a payment with an already-recorded refund.
  The target is the original grant times the succeeded refund total divided by the
  charged amount, rounded down once and capped at the grant. A refund takes back
  only unspent credit; a failed refund restores only credit it no longer needs to
  withhold. Refund adjustments do not count as usage.
- `customer.subscription.deleted` records the subscription ID and Stripe end time, then
  caps every lot for that subscription at that time under the same account lock. A late
  invoice grant uses that cap on insertion. No subscription lookup is
  needed; a different subscription's lots remain unchanged.
- A bad signature returns 400. A failed required Stripe lookup or ledger write returns
  500 for Stripe to retry; the failed delivery does not publish a partial ledger update.

### V1 boundaries

- A Stripe outage can stop a refund before Flow identifies the payment. A grant
  already in the ledger, or one delivered separately in the meantime, remains
  spendable until a refund delivery succeeds. Only the unspent share can be taken
  back at that point. Monitor failed refund deliveries in Stripe Workbench. If
  [automatic retries](https://docs.stripe.com/webhooks#automatic-retries) are
  exhausted, fix the dependency, resend the failed event to this endpoint from
  Workbench, and confirm both the 2xx response and the ledger adjustment. If Stripe
  can no longer resend it, escalate to the billing operator for reconciliation
  against the Stripe payment and Flow transaction history; do not fabricate a
  webhook or edit credit rows.
- Do not enable manual collection (`send_invoice`) or partial payments for Flow
  subscriptions. Flow's auto-collected subscription invoices reject partial
  payment. The ledger assumes each supported invoice's grant has one payment,
  not several allocations that can be refunded separately.

Checkout and portal return URLs must be http(s) on `MERIDIAN_APP_ORIGIN` or the origin of
`WORKOS_REDIRECT_URI`, else 400 (`domain/return-urls.ts`); Stripe is given the parsed
`URL.href`. Production must set one of them; with neither set every checkout is refused.
