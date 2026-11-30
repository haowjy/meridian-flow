# features/billing

The client projects neither credits nor balance. Stripe owns payment truth and
the server `CreditLedger` owns balances and transactions. Writers see credits only
(`format.ts` formats the server's whole numbers); dollars show only where money is
paid, beside the credits they buy: a plan's price and the extra-credits amounts.

- One checkout attempt owns only the clicked control: the catalog stays usable,
  and pending, failure and Retry show on that control. Attempts are
  generation-fenced; only the latest may redirect or write the handoff.
- `?checkout=success` is a claim, not proof: the URL carries no session id, so the
  handoff saves the Checkout session id the server returned. A plan is confirmed when
  the Stripe subscription read (the one the plan card shows) reports that plan active;
  extra credits when the ledger lists a purchase with that `checkoutSessionId`. Otherwise
  show reconciling, then an honest timeout. A handoff saved by the build before
  sessions (`amountUsd`, `transactionFingerprints`) is still read, in `parseCheckoutBaseline`:
  delete that branch once no such handoff can be open.
- A subscriber's plan card comes from Stripe (`/api/billing/subscription`), not the
  ledger: it shows when the plan renews or ends, or that a payment failed, and the
  one way into Stripe's portal, Manage or cancel plan. The terms and `/support` name
  that control. Any subscription Stripe still holds open (past due, unpaid,
  incomplete, paused included) gets that control and no card offers Subscribe, so
  a writer never starts a second subscription. Plan switching is off in the portal
  (issue #2000), so a subscriber can't change plan yet.
- Plan checkout for a subscriber still returns a portal session, for a page
  loaded before the subscription. That return reuses the cancel URL and is neither
  a cancellation nor proof nothing was charged, so the handoff records whether it
  was checkout or portal.
- Clear marker and baseline only at terminal status, so a reload mid-poll resumes
  reconciliation.
- Return-notice copy never promises a balance update.
