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

Stripe owns payment truth; the ledger only follows its events.

- Grants: `checkout.session.completed` (payment mode, paid), its async-success twin and
  `invoice.paid`. The grant's lot identity (checkout session id, or the invoice line id)
  is also what a refund finds the lot by.
- `charge.refunded`: for each live refund of the charge, take back
  `grant × refund.amount / charge.amount` from the lot that payment granted, capped at the
  lot's remaining balance, so spent credit stays spent and the balance never goes negative.
  `ledger.revoke` is idempotent on the Stripe refund id (a `refund` transaction carries it)
  and runs under the same per-user advisory lock as FIFO consumption. The charge reaches
  its lot through the gateway: payment intent → checkout session, else invoice payment →
  invoice. A refund whose lot does not exist yet throws, so Stripe redelivers.
- `customer.subscription.deleted`: `ledger.expireSubscription` expires that subscription's
  unexpired lots now (lots carry `subscriptionId` in metadata), so entitlement falls back to
  the free grant.
- `invoice.payment_failed` and other events: acknowledged, no ledger change.
- Signature failures answer 400 with a fixed message; any other failure is a 500 and Stripe
  retries.

Checkout and portal return URLs must sit on `MERIDIAN_APP_ORIGIN` or the origin of
`WORKOS_REDIRECT_URI`, else 400 (`domain/return-urls.ts`). Production must set one of them;
with neither set every checkout is refused.
