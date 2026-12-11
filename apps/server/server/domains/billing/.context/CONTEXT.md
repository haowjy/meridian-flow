# Billing contracts

Runtime meters tokens; Billing owns the margin and the fixed web-search price.
Calls and swap previews must use the same margin. BYO Anthropic API-key model
calls (`pricingSnapshot.billing = "byo"`) and Flow-sponsored compaction on BYO
threads (`pricingSnapshot.billing = "flow_sponsored"`) bypass holds and credit
debits (`millicredits: "0"`) while recording estimated list price in `costUsd`;
`web_search` still debits Flow credits independently.

## Model-call holds

Holds coordinate calls in one process, not across replicas, and do not limit
the provider invoice. A call may spend the last positive balance and take it
below zero; a call waiting behind other holds has not necessarily run out of
credits. Keep the account lock over balance read, admission, waiter registration
and release. Debit outside the turn transaction and hold until the debit commits;
releasing early lets a concurrent call admit against the old balance.

## Writers see credits

Keep money in integer millicredits in the ledger, and convert to credits once
at the service boundary. Project monthly and extra balances after applying debt
across both, so the displayed buckets never overstate spendable credit. The
plan sizing rule belongs to Billing, not the app. Arrival limits filter out
consumption before applying `limit`, so reply rows never crowd arrivals out of
Recent activity; refunds preserve their signed millicredit precision.

## Plans and products are data

Once a Stripe Price is exposed, its config row, grant, env name and Price
binding are immutable. Retire the row with `offered: false`; use a new row and
Price to change the grant. A delayed invoice must still get its original grant.
Unknown invoice Prices fail delivery for retry. Stripe metadata is not a
second source for grants.

Plan names and descriptions are translated app copy; only `stripeProductName`
lives in billing because Stripe shows it in Checkout.

## Contracts

- The FIFO SQL function owns usage idempotency. Return its persisted consumption
  group, never a local identifier. The free-tier key fences concurrent grants.
- Subscription entitlement depends on unexpired lots, not remaining credit.
  A drained subscription lot still blocks the free grant.
- Roleplay bills the player using ordinary holds and settlement. Usage points
  to a Play Session, not a chat; chat spend queries still select by thread ID.

## Stripe webhooks

[Register the snapshot endpoint](../../../../../../docs/deploy/README.md#stripe-webhook)
for `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`invoice.paid`, `customer.subscription.deleted`, `refund.created`,
`refund.updated`, `refund.failed`, `charge.refund.updated` and
`charge.refunded`. `invoice.payment_failed` is optional.

Refund facts outlive delivery order. Under the FIFO account lock, each refund
reconciles its lot if present, and each grant reconciles refunds already seen.
An older snapshot cannot roll back a newer refund or erase one it did not see.
Refunds take back only unspent credit; reversals restore only what no longer
needs withholding. Refund adjustments are not usage.

A subscription deletion caps its lots at Stripe's end time, including invoices
that arrive late. Stripe owns active subscription state: send a writer with
an open subscription to the portal rather than a second Checkout.

Do not enable manual collection or partial payments; a supported invoice grant
assumes one payment. If Stripe cannot identify the payment, its credit stays
spendable until refund delivery succeeds. Monitor failures in Workbench. After
fixing the dependency, resend and check the ledger; if Stripe can no longer
resend, escalate for reconciliation. Never fabricate a webhook or edit credit rows.
