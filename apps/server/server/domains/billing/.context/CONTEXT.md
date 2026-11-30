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

Stripe owns payment truth; the ledger only follows its events. Events to register on the
webhook endpoint: `checkout.session.completed`, `checkout.session.async_payment_succeeded`,
`invoice.paid`, `charge.refunded`, `charge.refund.updated`, `customer.subscription.deleted`
(`invoice.payment_failed` may be registered; it changes nothing). Stripe does not order
events, so every handler reads Stripe's current state and converges in either order.

- Grants: `checkout.session.completed` (payment mode, paid), its async-success twin and
  `invoice.paid`. The grant's lot identity (checkout session id, or the invoice line id)
  is also what a refund finds the lot by. After a subscription grant the handler asks
  Stripe whether the subscription has ended and, if so, expires its lots, so a late
  `invoice.paid` cannot revive a cancelled plan.
- `charge.refunded` and `charge.refund.updated`: read the charge, the full set of its
  refunds (paged) and the payment that granted the lot. Only `succeeded` refunds count.
  `ledger.reconcileRefund` moves the lot to exactly `original grant × refunded / charged`
  (a full refund is exactly the grant): it revokes the difference up to the lot's unspent
  remainder, so spent credit stays spent and the balance never goes negative, and it
  restores the difference when a refund that was counted later fails. It is idempotent by
  construction and runs under the same per-user advisory lock as FIFO consumption. A
  refund delivered before its payment grants the lot first (the grant is idempotent).
  Refund adjustments are `refund` transactions and do not count as consumption.
- `customer.subscription.deleted`: `ledger.expireSubscription` expires that subscription's
  unexpired lots now (lots carry `subscriptionId` in metadata), so entitlement falls back to
  the free grant.
- Signature failures answer 400 with a fixed message; any other failure is a 500 and Stripe
  retries.

Checkout and portal return URLs must be http(s) on `MERIDIAN_APP_ORIGIN` or the origin of
`WORKOS_REDIRECT_URI`, else 400 (`domain/return-urls.ts`); Stripe is given the parsed
`URL.href`. Production must set one of them; with neither set every checkout is refused.
