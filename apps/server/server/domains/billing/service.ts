import type {
  BillingBalanceResponse,
  BillingByoUsageResponse,
  BillingProductsResponse,
  BillingSubscriptionResponse,
  BillingTransaction,
  BillingTransactionsResponse,
  BillingWebhookResponse,
  CreateCheckoutSessionRequest,
  CreateCheckoutSessionResponse,
  CreatePortalSessionResponse,
} from "@meridian/contracts/protocol";
import { exactCredits } from "../../shared/credits.js";
import type { ByoUsageReader } from "./domain/byo-usage-reader.js";
import {
  BILLING_PLANS,
  type BillingCatalogServerEntry,
  type BillingPlanPriceBinding,
  billingPlanPriceBindings,
  catalogEntry,
  EXTRA_USAGE,
  publicCatalogEntry,
} from "./domain/catalog.js";
import {
  type CreditLedger,
  type CreditLotView,
  type CreditTransactionRow,
  isUnexpiredLot,
  spendableAfterDebt,
} from "./domain/credit-ledger.js";
import { BillingRequestError } from "./domain/errors.js";
import { ensureFreeTier } from "./domain/free-grants.js";
import { isFreeTierGrantReason } from "./domain/grant-identity.js";
import { millicreditsToCredits, usdToMillicredits } from "./domain/money.js";
import { appUrl, ownReturnUrl } from "./domain/return-urls.js";
import type { StripeBillingGateway, StripeCustomers } from "./domain/stripe.js";
import {
  isSubscriptionCreateInvoice,
  resolvePaymentGrant,
  resolveStripeGrantOrigin,
  type StripeWebhookEventLike,
  subscriptionOf,
} from "./domain/stripe-webhook-grants.js";
import { type BillingUsagePolicy, createBillingUsagePolicy } from "./domain/usage-policy.js";

export { BillingRequestError } from "./domain/errors.js";

export interface BillingServiceDeps {
  ledger: CreditLedger;
  byoUsageReader?: ByoUsageReader;
  usagePolicy: BillingUsagePolicy;
  stripeGateway: StripeBillingGateway | null;
  stripeCustomers: StripeCustomers;
  env: NodeJS.ProcessEnv;
  onSubscriptionStarted?: (input: {
    userId: string;
    entryId: string | null;
    stripeEventId?: string;
  }) => void;
}

export type BillingDomainDeps = Omit<BillingServiceDeps, "usagePolicy">;

export interface BillingSpendReader {
  getThreadDebitTotal(input: { userId: string; threadId: string }): Promise<string>;
}

function isFreeTierLot(lot: CreditLotView): boolean {
  return lot.source === "grant" && (lot.grantReason ?? "").startsWith("free_tier_");
}

function includedLot(lots: CreditLotView[]): CreditLotView | null {
  const unexpired = lots.filter((lot) => isUnexpiredLot(lot));
  return (
    unexpired.find((lot) => lot.source === "subscription") ?? unexpired.find(isFreeTierLot) ?? null
  );
}

function monthlyCredits(
  lot: CreditLotView | null,
  uncoveredDebt: bigint,
): BillingBalanceResponse["monthlyCredits"] {
  if (!lot) return { mode: "none" };
  return {
    mode: lot.source === "subscription" ? "subscription" : "free",
    remaining: millicreditsToCredits(lot.balanceMillicredits),
    allowance: millicreditsToCredits(lot.originalMillicredits),
    overBudget: uncoveredDebt > 0n,
  };
}

async function billingBalance(
  deps: BillingServiceDeps,
  input: { userId: string },
): Promise<BillingBalanceResponse> {
  const canStartTurn = await deps.usagePolicy.canStartTurn(input.userId);
  const breakdown = await deps.ledger.getBalanceBreakdown({ userId: input.userId });
  const { lots, uncoveredDebt } = spendableAfterDebt(breakdown.lots);
  const extra = lots.reduce((sum, lot) => {
    return lot.source === "purchase" ? sum + BigInt(lot.balanceMillicredits) : sum;
  }, 0n);

  return {
    extraCredits: millicreditsToCredits(extra),
    canStartTurn,
    monthlyCredits: monthlyCredits(includedLot(lots), uncoveredDebt),
  };
}

function transactionKind(row: CreditTransactionRow): BillingTransaction["kind"] {
  if (row.transactionType === "refund") return "refund";
  if (row.sourceType === "purchase") return "purchase";
  if (row.sourceType === "subscription" || isFreeTierGrantReason(row.grantReason)) {
    return "monthly";
  }
  return "adjustment";
}

function billingTransaction(row: CreditTransactionRow): BillingTransaction {
  return {
    kind: transactionKind(row),
    checkoutSessionId: row.transactionType === "purchase" ? row.stripeGrantId : null,
    credits:
      row.transactionType === "refund"
        ? exactCredits(row.amountMillicredits)
        : millicreditsToCredits(row.amountMillicredits),
    createdAt: row.createdAt,
  };
}

async function billingTransactions(
  deps: BillingServiceDeps,
  input: { userId: string; limit?: number },
): Promise<BillingTransactionsResponse> {
  await ensureFreeTier(deps.ledger, input.userId);
  const transactions = await deps.ledger.listTransactions({ ...input, arrivalsOnly: true });
  return { transactions: transactions.map(billingTransaction) };
}

async function billingByoUsage(
  deps: BillingServiceDeps,
  input: { userId: string; limit?: number },
): Promise<BillingByoUsageResponse> {
  if (!deps.byoUsageReader) return { entries: [] };
  const entries = await deps.byoUsageReader.listByoUsage(input);
  return { entries };
}

function billingProducts(
  deps: BillingServiceDeps,
  planPrices: ReadonlyMap<string, BillingPlanPriceBinding>,
): BillingProductsResponse {
  const stripeConfigured = deps.stripeGateway !== null;
  return {
    entries: [...BILLING_PLANS, EXTRA_USAGE].map((entry) =>
      publicCatalogEntry(entry, {
        checkoutAvailable:
          stripeConfigured &&
          (entry.kind === "extra-usage" || planPriceForEntry(planPrices, entry.id) !== null),
      }),
    ),
    stripeConfigured,
  };
}

function planPriceForEntry(
  planPrices: ReadonlyMap<string, BillingPlanPriceBinding>,
  entryId: string,
): string | null {
  for (const [priceId, binding] of planPrices) {
    if (binding.entryId === entryId) return priceId;
  }
  return null;
}

function extraUsageGrantMillicredits(body: CreateCheckoutSessionRequest): string {
  if (!body.amountUsd)
    throw new BillingRequestError("amountUsd is required for extra usage checkout");
  const amountMillicredits = usdToMillicredits(body.amountUsd);
  const minMillicredits = usdToMillicredits(EXTRA_USAGE.amountOptions.minUsd);
  const maxMillicredits = usdToMillicredits(EXTRA_USAGE.amountOptions.maxUsd);
  if (amountMillicredits < minMillicredits)
    throw new BillingRequestError(`amountUsd must be at least ${EXTRA_USAGE.amountOptions.minUsd}`);
  if (amountMillicredits > maxMillicredits)
    throw new BillingRequestError(`amountUsd must be at most ${EXTRA_USAGE.amountOptions.maxUsd}`);
  return amountMillicredits.toString();
}

function checkoutEntry(entry: BillingCatalogServerEntry, body: CreateCheckoutSessionRequest) {
  if (entry.kind === "extra-usage") {
    return {
      kind: "extra-usage" as const,
      grantMillicredits: extraUsageGrantMillicredits(body),
      catalogId: entry.id,
    };
  }
  return { kind: "plan" as const };
}

async function createBillingCheckoutSession(
  deps: BillingServiceDeps,
  planPrices: ReadonlyMap<string, BillingPlanPriceBinding>,
  input: { userId: string; body: CreateCheckoutSessionRequest },
): Promise<CreateCheckoutSessionResponse> {
  if (!deps.stripeGateway) throw new Error("Stripe checkout is not configured");
  const successUrl = ownReturnUrl(deps.env, "successUrl", input.body.successUrl);
  const cancelUrl = ownReturnUrl(deps.env, "cancelUrl", input.body.cancelUrl);
  const entry = catalogEntry(input.body.entryId);
  if (!entry) throw new BillingRequestError("Unknown billing entry");
  const stripePriceId = entry.kind === "plan" ? planPriceForEntry(planPrices, entry.id) : null;
  if (entry.kind === "plan" && !stripePriceId) {
    throw new BillingRequestError("Billing entry is not available for checkout");
  }

  const customerId = await deps.stripeCustomers.getOrCreate(input.userId);
  if (entry.kind === "plan") {
    const subscription = await deps.stripeGateway.getSubscription(customerId);
    if (subscription) {
      const portal = await deps.stripeGateway.createPortalSession({
        customerId,
        returnUrl: cancelUrl,
      });
      return { kind: "portal", url: portal.url };
    }
  }

  const session = await deps.stripeGateway.createCheckoutSession({
    customerId,
    userId: input.userId,
    entry: checkoutEntry(entry, input.body),
    stripePriceId,
    successUrl,
    cancelUrl,
  });
  return { kind: "checkout", sessionId: session.id, url: session.url };
}

async function billingSubscription(
  deps: BillingServiceDeps,
  planPrices: ReadonlyMap<string, BillingPlanPriceBinding>,
  input: { userId: string },
): Promise<BillingSubscriptionResponse> {
  if (!deps.stripeGateway) return { subscription: null };
  const customerId = await deps.stripeCustomers.find(input.userId);
  if (!customerId) return { subscription: null };
  const subscription = await deps.stripeGateway.getSubscription(customerId);
  if (!subscription) return { subscription: null };
  const plan = subscription.priceId ? planPrices.get(subscription.priceId) : undefined;
  return {
    subscription: {
      entryId: plan?.entryId ?? null,
      status: subscription.status,
      ending: subscription.cancelAt !== null,
      periodEnd: subscription.cancelAt ?? subscription.periodEnd,
    },
  };
}

async function createBillingPortalSession(
  deps: BillingServiceDeps,
  input: { userId: string },
): Promise<CreatePortalSessionResponse> {
  if (!deps.stripeGateway) throw new Error("Stripe checkout is not configured");
  const customerId = await deps.stripeCustomers.find(input.userId);
  if (!customerId) throw new BillingRequestError("No Stripe customer for this account");
  return deps.stripeGateway.createPortalSession({
    customerId,
    returnUrl: appUrl(deps.env, "/billing"),
  });
}

function constructWebhookEvent(
  gateway: StripeBillingGateway,
  input: { payload: string; signature: string | null },
): StripeWebhookEventLike {
  if (!input.signature) throw new BillingRequestError("Stripe signature is required");
  try {
    return gateway.constructWebhookEvent({ rawBody: input.payload, signature: input.signature });
  } catch {
    throw new BillingRequestError("Invalid Stripe signature");
  }
}

async function handleBillingWebhook(
  deps: BillingServiceDeps,
  planPrices: ReadonlyMap<string, BillingPlanPriceBinding>,
  input: { payload: string; signature: string | null },
): Promise<BillingWebhookResponse> {
  const gateway = deps.stripeGateway;
  if (!gateway) throw new Error("Stripe webhook is not configured");
  const event = constructWebhookEvent(gateway, input);
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
    case "invoice.paid": {
      const origin = resolveStripeGrantOrigin({
        kind: event.type === "invoice.paid" ? "invoice" : "checkout-session",
        object: event.data.object,
      });
      if (!origin) break;
      const grant = resolvePaymentGrant(origin, planPrices);
      await deps.ledger.grant(grant);
      if (event.type === "invoice.paid" && isSubscriptionCreateInvoice(event.data.object)) {
        const entryId = typeof grant.metadata?.entryId === "string" ? grant.metadata.entryId : null;
        deps.onSubscriptionStarted?.({
          userId: origin.userId,
          entryId,
          ...(event.id ? { stripeEventId: event.id } : {}),
        });
      }
      break;
    }
    case "charge.refunded":
    case "charge.refund.updated":
    case "refund.created":
    case "refund.updated":
    case "refund.failed": {
      const context = await gateway.getChargeRefundContext(event.data.object);
      if (!context?.origin || !context.refunds.length) break;
      const origin = resolveStripeGrantOrigin(context.origin);
      if (origin) {
        await deps.ledger.recordStripeRefunds({
          userId: origin.userId,
          stripeGrantId: origin.stripeGrantId,
          chargedMinor: context.chargedMinor,
          refunds: context.refunds,
        });
      }
      break;
    }
    case "customer.subscription.deleted": {
      const ended = subscriptionOf(event);
      if (ended) await deps.ledger.endSubscription(ended);
      break;
    }
    default:
      break;
  }
  return { received: true };
}

export interface BillingService {
  balance(input: { userId: string }): Promise<BillingBalanceResponse>;
  transactions(input: { userId: string; limit?: number }): Promise<BillingTransactionsResponse>;
  byoUsage(input: { userId: string; limit?: number }): Promise<BillingByoUsageResponse>;
  products(): BillingProductsResponse;
  createCheckoutSession(input: {
    userId: string;
    body: CreateCheckoutSessionRequest;
  }): Promise<CreateCheckoutSessionResponse>;
  subscription(input: { userId: string }): Promise<BillingSubscriptionResponse>;
  createPortalSession(input: { userId: string }): Promise<CreatePortalSessionResponse>;
  handleWebhook(input: {
    payload: string;
    signature: string | null;
  }): Promise<BillingWebhookResponse>;
}

function createBillingService(deps: BillingServiceDeps): BillingService {
  const planPrices = billingPlanPriceBindings(deps.env, {
    requireRetired: deps.stripeGateway !== null,
  });
  return {
    balance: (input) => billingBalance(deps, input),
    transactions: (input) => billingTransactions(deps, input),
    byoUsage: (input) => billingByoUsage(deps, input),
    products: () => billingProducts(deps, planPrices),
    createCheckoutSession: (input) => createBillingCheckoutSession(deps, planPrices, input),
    subscription: (input) => billingSubscription(deps, planPrices, input),
    createPortalSession: (input) => createBillingPortalSession(deps, input),
    handleWebhook: (input) => handleBillingWebhook(deps, planPrices, input),
  };
}

export interface BillingDomain {
  service: BillingService;
  usagePolicy: BillingUsagePolicy;
  spendReader: BillingSpendReader;
}

export function createBillingDomain(deps: BillingDomainDeps): BillingDomain {
  const usagePolicy = createBillingUsagePolicy(deps.ledger);
  return {
    service: createBillingService({ ...deps, usagePolicy }),
    usagePolicy,
    spendReader: {
      getThreadDebitTotal: (input) => deps.ledger.getThreadDebitTotal(input),
    },
  };
}
