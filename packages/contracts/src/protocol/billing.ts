/**
 * Every plan id the server's billing config may list. The app keys each plan's display copy by
 * these, so a plan without copy fails the app's typecheck, and a config id missing here fails boot.
 */
export const BILLING_PLAN_IDS = ["plan_standard", "plan_premium"] as const;
export type BillingPlanId = (typeof BILLING_PLAN_IDS)[number];

export interface BillingPlanEntry {
  id: BillingPlanId;
  kind: "plan";
  priceUsd: string;
  monthlyCredits: number;
  interval: "month" | "year";
  checkoutAvailable: boolean;
}

export interface BillingExtraUsageEntry {
  id: string;
  kind: "extra-usage";
  checkoutAvailable: boolean;
  amountOptions: {
    minUsd: string;
    maxUsd: string;
    defaultUsd: string;
    presetsUsd: string[];
    creditsPerUsd: number;
  };
}

export type BillingCatalogEntry = BillingPlanEntry | BillingExtraUsageEntry;

export interface BillingProductsResponse {
  entries: BillingCatalogEntry[];
  stripeConfigured: boolean;
}

export interface CreateCheckoutSessionRequest {
  entryId: string;
  amountUsd?: string;
  successUrl: string;
  cancelUrl: string;
}

export type CreateCheckoutSessionResponse =
  | { kind: "checkout"; sessionId: string; url: string }
  | { kind: "portal"; url: string };

/** Stripe's status for a subscription it still holds open. */
export type BillingSubscriptionStatus =
  | "active"
  | "trialing"
  | "past_due"
  | "unpaid"
  | "incomplete"
  | "paused";

export interface BillingSubscription {
  /** Null when Stripe bills a price this catalog doesn't name. */
  entryId: string | null;
  status: BillingSubscriptionStatus;
  ending: boolean;
  periodEnd: string;
}

export interface BillingSubscriptionResponse {
  subscription: BillingSubscription | null;
}

export interface CreatePortalSessionResponse {
  url: string;
}

/** Whole credits; the server rounds what's left down. `overBudget` means debt is left after the monthly and extra credits are used up. */
export type BillingMonthlyCredits =
  | { mode: "none" }
  | { mode: "subscription" | "free"; remaining: number; allowance: number; overBudget: boolean };

export interface BillingBalanceResponse {
  extraCredits: number;
  canStartTurn: boolean;
  monthlyCredits: BillingMonthlyCredits;
}

/** What arrives in a writer's balance. Replies' consumption isn't listed. Arrivals are whole credits; a refund is exact, to the millicredit. */
export interface BillingTransaction {
  /** `purchase` is extra credits bought; `monthly` a plan's or the free tier's grant. */
  kind: "purchase" | "monthly" | "refund" | "adjustment";
  /** The Checkout session that paid for a purchase. */
  checkoutSessionId: string | null;
  credits: number;
  createdAt: string;
}

export interface BillingTransactionsResponse {
  transactions: BillingTransaction[];
}

export interface BillingByoUsageEntry {
  id: string;
  provider: string;
  model: string;
  authMode: "api_key";
  inputTokens: number;
  outputTokens: number;
  estimatedListPriceUsd: string;
  createdAt: string;
}

export interface BillingByoUsageResponse {
  entries: BillingByoUsageEntry[];
}

export interface BillingWebhookResponse {
  received: true;
}
