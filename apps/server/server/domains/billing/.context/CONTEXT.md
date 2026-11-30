# domains/billing — Stripe gateway and FIFO credit ledger

Runtime owns model token rates; billing receives metered millicredits. Billing owns the
charge margin, and `lib/compose.ts` hands it to runtime as `margin`, an exact
numerator/denominator, so `runtime/costing` never imports billing.

## Plans and products are data

`domain/billing-config.json` holds the plans, the free grant, the extra-usage product (name, Stripe
product name, amount bounds, presets) and the margin. `domain/billing-config.ts` validates it with
zod at module load, relationships included: unique entry ids and Stripe price env names, grants as
positive integer millicredit strings no larger than the ledger can store (`assertPositiveMillicredits`), `min <= default <= max`, presets within bounds, margin a
positive decimal. A bad file stops the server booting. `domain/catalog.ts` shapes it for callers.

- Never delete a plan row once its Price has been sold: retire it with `offered: false` (absent means
  true) and keep it for good, since Stripe can deliver an invoice late, after a cancellation. Add a
  Price's row before the Price is exposed anywhere (checkout, a Stripe dashboard link). The config is
  the only source of a Price's grant; Price metadata carries none. The catalog and checkout skip retired rows, but
  `billingPlanPriceBindings` still binds their Price to the entry and grant, so an invoice paid on a
  retired Price still grants; settlement throws on an unknown price id
  (`domain/stripe-webhook-grants.ts`). A retired row keeps its unique id and Price env name, and the Price that
  name points at never changes: replacing a plan is a new row with a new env name, never re-pointing an
  old one. The Price bindings are built once when the service starts: two rows whose env values name the
  same Stripe Price stop it, and where Stripe is configured so does a retired row whose env value is unset.
- Changing a grant changes new lots only; lots already granted keep their amount.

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
