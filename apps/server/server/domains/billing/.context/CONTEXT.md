# domains/billing — Stripe gateway and FIFO credit ledger

Runtime owns model token rates; billing receives metered millicredits. Billing owns the
charge margin, and `lib/compose.ts` hands the same exact fraction to model calls
and chat swap previews. Web search uses the same holds as model calls, but billing
owns the fixed search price. The tool reports whether it completed the search and
recorded the returned addresses; only then does billing debit the search charge.

## Model-call holds

One usage policy per server holds estimated charges in memory, per writer. Starting
a turn still checks the committed balance. Before dispatch, a call is admitted if
the committed balance is positive and at least as large as the current holds. That
call can take the remainder below zero. If a positive balance is already held by
other calls, wait for a release and check again; only a spent committed balance
returns `credits_exhausted`.

The account lock covers the balance read, admission, waiter registration and
release. Do not drop the hold early: a read that started before the debit committed
could then admit another call against the old balance. Debit outside all turn
transactions. On success the standalone ledger statement commits before release;
on failure release and propagate the error. Unmetered calls and calls cancelled
before dispatch release without a debit. A hold is an estimate, not a wire output
limit or a provider-invoice bound, and only applies in this server process.

[The usage policy DB test](../domain/usage-policy.db.test.ts) pins this order: a
second call waits while the first debit is uncommitted, then is refused when
the committed balance is spent.

## Writers see credits

The ledger's unit is the millicredit (100,000 per dollar); a writer's unit is the credit, 1,000
millicredits or one cent. Billing owns the dollar and Stripe cent scales; it shares
only the credit unit and exact credit conversion with runtime. The service converts once at the
response (`millicreditsToCredits`, rounded toward zero so a balance never reads higher than it is)
and the app formats a number. `balance` returns
`extraCredits` and `monthlyCredits` (`remaining`, `allowance`, `overBudget`), projected from the ledger's lots
in spend order with debt drawn across them first (`spendableAfterDebt`), so the two numbers never sum to more
than the ledger can spend; `overBudget` means debt is left after every lot. `transactions` lists only what
arrived (`arrivalsOnly` leaves out consumption, so the limit counts arrivals), in `credits`. Dollars cross
the wire only where money is paid: a plan's `priceUsd` and the extra-usage amounts, each with the credits it
buys (`monthlyCredits`, `creditsPerUsd`). A plan grants its price times the margin, so Standard ($10) grants
1,150 credits and Premium ($25) 2,875; the sizing rule is never written in the app. A transaction's label is derived on read
from its type and lot source (`transactionLabel`; a refund is "Refund" whatever lot it touched), so rows stored under
older wording read the same as new ones; the ledger stores no label. Arrivals are whole credits; a refund shows its
exact signed amount, to the millicredit. A purchase row carries its Checkout session (`checkoutSessionId`), which
the app uses to confirm a checkout.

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
- To change a grant, add a new Price with its own row and env name; never edit an existing row's grant.
  Lots already granted keep their amount, but an invoice paid before the edit and delivered after it
  would be granted the edited amount.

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
  ID. An invoice grant uses the Price ID from that invoice line to find the grant
  in the startup bindings, even for a retired Price. An unknown Price fails the
  delivery so Stripe retries. Replaying a paid event cannot grant twice. Refunds
  use the stored lot and do not consult the config.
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

Roleplay uses the same model-call hold and settlement as chats. Its usage
metadata names a `playSessionId` instead of a thread and root thread, and the
player's account pays. Thread spend queries still select by thread ID.
