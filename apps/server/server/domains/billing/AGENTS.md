# domains/billing

Stripe owns subscriptions and payment truth. Don't add a subscription store or
payment-provider abstraction. Ask Stripe for subscription status. The ledger
records only terminal subscription ends; infer entitlement from unexpired lots. Ledger contracts: [`.context/CONTEXT.md`](.context/CONTEXT.md).
