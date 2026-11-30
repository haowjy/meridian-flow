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

Signature failures answer 400 with a fixed message; any other failure is a 500 and Stripe
retries.

Checkout return URLs must be http(s) on `MERIDIAN_APP_ORIGIN` or the origin of
`WORKOS_REDIRECT_URI`, else 400 (`domain/return-urls.ts`); Stripe is given the parsed
`URL.href`. The portal's return URL takes no input: the server builds `/billing` on the first
of those origins. Production must set one of them; with neither set every checkout and portal
session is refused.

## Subscriptions

`getSubscription` returns any subscription Stripe still holds open: every status except
`canceled` and `incomplete_expired`. A writer with one gets the portal, never a second
checkout, whatever its status. Ports for Stripe live in `domain/stripe.ts`; adapters import
them from there, never from `service.ts`.
