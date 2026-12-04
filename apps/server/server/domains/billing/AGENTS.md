# domains/billing

## Start here

- [holds and grants](service.ts)
- [ledger contract](domain/credit-ledger.ts)
- [plans and products](domain/billing-config.ts)
- [refund and webhook grants](domain/stripe-webhook-grants.ts)
- [Stripe boundary](adapters/stripe/stripe-gateway.ts)

Stripe owns subscriptions and payment truth. Don't add a subscription store or
payment-provider abstraction. Ask Stripe for subscription status. The ledger
records only terminal subscription ends; infer entitlement from unexpired lots. Ledger contracts: [`.context/CONTEXT.md`](.context/CONTEXT.md).
