import type { BillingSubscriptionStatus } from "@meridian/contracts/protocol";
import type { ChargeRefunds } from "./credit-ledger.js";
import type { StripePaymentOrigin, StripeWebhookEventLike } from "./stripe-webhook-grants.js";

export type StripeSubscriptionStatus = BillingSubscriptionStatus;

export interface StripeSubscription {
  id: string;
  status: StripeSubscriptionStatus;
  priceId: string | null;
  periodEnd: string;
  cancelAt: string | null;
}

export interface StripeCheckoutInput {
  customerId: string;
  userId: string;
  entry: { kind: "plan" } | { kind: "extra-usage"; grantMillicredits: string; catalogId: string };
  stripePriceId: string | null;
  successUrl: string;
  cancelUrl: string;
}

export interface StripeBillingGateway {
  createCustomer(input: { userId: string }): Promise<{ id: string }>;
  createCheckoutSession(input: StripeCheckoutInput): Promise<{ id: string; url: string }>;
  createPortalSession(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  /** The customer's subscription Stripe still holds open (anything not cancelled or expired), or null. */
  getSubscription(customerId: string): Promise<StripeSubscription | null>;
  getChargeRefundContext(
    object: unknown,
  ): Promise<(ChargeRefunds & { origin: StripePaymentOrigin | null }) | null>;
  constructWebhookEvent(input: { rawBody: string; signature: string }): StripeWebhookEventLike;
}

export interface StripeCustomers {
  find(userId: string): Promise<string | null>;
  getOrCreate(userId: string): Promise<string>;
}
