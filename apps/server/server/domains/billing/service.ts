import type {
  BillingBalanceResponse,
  BillingProductsResponse,
  BillingTransaction,
  BillingTransactionsResponse,
  BillingWebhookResponse,
  CreateCheckoutSessionRequest,
  CreateCheckoutSessionResponse,
} from "@meridian/contracts/protocol";
import type { StripeBillingGateway, StripeWebhookEvent } from "./adapters/stripe/stripe-gateway.js";
import {
  BILLING_PLANS,
  type BillingCatalogServerEntry,
  type BillingPlanCatalogEntry,
  catalogEntry,
  EXTRA_USAGE,
  publicCatalogEntry,
} from "./domain/catalog.js";
import type { CreditLedger, CreditLotView, CreditTransactionRow } from "./domain/credit-ledger.js";
import { BillingRequestError } from "./domain/errors.js";
import { ensureFreeTier } from "./domain/free-grants.js";
import { millicreditsToUsd, usdToMillicredits } from "./domain/money.js";
import { ownReturnUrl } from "./domain/return-urls.js";
import {
  resolvePaymentGrant,
  resolveStripeGrantOrigin,
  subscriptionOf,
} from "./domain/stripe-webhook-grants.js";
import { type BillingUsagePolicy, createBillingUsagePolicy } from "./domain/usage-policy.js";

export { BillingRequestError } from "./domain/errors.js";

export interface BillingServiceDeps {
  ledger: CreditLedger;
  usagePolicy: BillingUsagePolicy;
  stripeGateway: StripeBillingGateway | null;
  getOrCreateStripeCustomer: (userId: string) => Promise<string>;
  env: NodeJS.ProcessEnv;
}

export type BillingDomainDeps = Omit<BillingServiceDeps, "usagePolicy">;

export interface BillingSpendReader {
  getThreadDebitTotal(input: { userId: string; threadId: string }): Promise<string>;
}

function isUnexpired(lot: CreditLotView, now = new Date()): boolean {
  return lot.expiresAt === null || new Date(lot.expiresAt).getTime() > now.getTime();
}

function isFreeTierLot(lot: CreditLotView): boolean {
  return lot.source === "grant" && (lot.grantReason ?? "").startsWith("free_tier_");
}

function includedLot(lots: CreditLotView[]): CreditLotView | null {
  const unexpired = lots.filter((lot) => isUnexpired(lot));
  return (
    unexpired.find((lot) => lot.source === "subscription") ?? unexpired.find(isFreeTierLot) ?? null
  );
}

function debtMagnitude(lots: CreditLotView[]): bigint {
  return lots.reduce((sum, lot) => {
    if (lot.source !== "debt") return sum;
    const balance = BigInt(lot.balanceMillicredits);
    return balance < 0n ? sum - balance : sum;
  }, 0n);
}

function includedUsagePercent(lot: CreditLotView, lots: CreditLotView[]): number {
  const original = BigInt(lot.originalMillicredits);
  if (original <= 0n) return 0;
  const used = original - BigInt(lot.balanceMillicredits) + debtMagnitude(lots);
  return Number((used * 10_000n) / original) / 100;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function includedUsage(
  lot: CreditLotView | null,
  lots: CreditLotView[],
): BillingBalanceResponse["includedUsage"] {
  if (!lot) return { mode: "none" };
  const consumedPercent = includedUsagePercent(lot, lots);
  return {
    mode: lot.source === "subscription" ? "subscription" : "free",
    remainingPercent: clamp(round2(100 - consumedPercent), 0, 100),
    overBudget: consumedPercent > 100,
  };
}

async function billingBalance(
  deps: BillingServiceDeps,
  input: { userId: string },
): Promise<BillingBalanceResponse> {
  const canStartTurn = await deps.usagePolicy.canStartTurn(input.userId);
  const breakdown = await deps.ledger.getBalanceBreakdown({ userId: input.userId });
  const displayLot = includedLot(breakdown.lots);
  const purchasedBalance = breakdown.lots.reduce((sum, lot) => {
    return lot.source === "purchase" ? sum + BigInt(lot.balanceMillicredits) : sum;
  }, 0n);

  return {
    purchasedBalanceUsd: millicreditsToUsd(purchasedBalance),
    canStartTurn,
    includedUsage: includedUsage(displayLot, breakdown.lots),
  };
}

function transactionKind(row: CreditTransactionRow): BillingTransaction["kind"] {
  if (row.transactionType === "purchase") return "purchase";
  if (row.transactionType === "grant") return "grant";
  if (row.transactionType === "consumption") return "consumption";
  return "adjustment";
}

function transactionLabel(row: CreditTransactionRow): string {
  if (row.displayReason) return row.displayReason;
  if (row.transactionType === "consumption") return "Model usage";
  return "Billing adjustment";
}

function billingTransaction(row: CreditTransactionRow): BillingTransaction {
  return {
    kind: transactionKind(row),
    label: transactionLabel(row),
    amountUsd: millicreditsToUsd(row.amountMillicredits),
    createdAt: row.createdAt,
  };
}

async function billingTransactions(
  deps: BillingServiceDeps,
  input: { userId: string; limit?: number },
): Promise<BillingTransactionsResponse> {
  await ensureFreeTier(deps.ledger, input.userId);
  const transactions = await deps.ledger.listTransactions(input);
  const totalConsumed = transactions.reduce(
    (sum, tx) => (tx.transactionType === "consumption" ? sum - BigInt(tx.amountMillicredits) : sum),
    0n,
  );
  return {
    transactions: transactions.map(billingTransaction),
    usage: {
      totalConsumedUsd: millicreditsToUsd(totalConsumed),
      transactionCount: transactions.length,
    },
  };
}

function billingProducts(deps: BillingServiceDeps): BillingProductsResponse {
  const stripeConfigured = deps.stripeGateway !== null;
  return {
    entries: [...BILLING_PLANS, EXTRA_USAGE].map((entry) =>
      publicCatalogEntry(entry, {
        checkoutAvailable: entryCheckoutAvailable(deps, entry),
      }),
    ),
    stripeConfigured,
  };
}

function entryCheckoutAvailable(
  deps: BillingServiceDeps,
  entry: BillingCatalogServerEntry,
): boolean {
  if (!deps.stripeGateway) return false;
  if (entry.kind === "extra-usage") return true;
  return Boolean(deps.env[entry.stripePriceEnv]);
}

function stripePriceId(env: NodeJS.ProcessEnv, entry: BillingPlanCatalogEntry): string {
  const priceId = env[entry.stripePriceEnv];
  if (!priceId) throw new Error(`Stripe price env ${entry.stripePriceEnv} is not configured`);
  return priceId;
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
  input: { userId: string; body: CreateCheckoutSessionRequest },
): Promise<CreateCheckoutSessionResponse> {
  if (!deps.stripeGateway) throw new Error("Stripe checkout is not configured");
  const successUrl = ownReturnUrl(deps.env, "successUrl", input.body.successUrl);
  const cancelUrl = ownReturnUrl(deps.env, "cancelUrl", input.body.cancelUrl);
  const entry = catalogEntry(input.body.entryId);
  if (!entry) throw new BillingRequestError("Unknown billing entry");
  if (!entryCheckoutAvailable(deps, entry)) {
    throw new BillingRequestError("Billing entry is not available for checkout");
  }

  const customerId = await deps.getOrCreateStripeCustomer(input.userId);
  if (entry.kind === "plan") {
    const liveSubscription = await deps.stripeGateway.getLiveSubscription(customerId);
    if (liveSubscription) {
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
    stripePriceId: entry.kind === "plan" ? stripePriceId(deps.env, entry) : null,
    successUrl,
    cancelUrl,
  });
  return { kind: "checkout", sessionId: session.id, url: session.url };
}

function constructWebhookEvent(
  gateway: StripeBillingGateway,
  input: { payload: string; signature: string | null },
): StripeWebhookEvent {
  if (!input.signature) throw new BillingRequestError("Stripe signature is required");
  try {
    return gateway.constructWebhookEvent({ rawBody: input.payload, signature: input.signature });
  } catch {
    throw new BillingRequestError("Invalid Stripe signature");
  }
}

async function handleBillingWebhook(
  deps: BillingServiceDeps,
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
      if (origin.source === "subscription" && (await deps.ledger.hasStripeGrant(origin))) break;
      const grant = await resolvePaymentGrant(origin, gateway.getPriceBinding);
      await deps.ledger.grant(grant);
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
  products(): BillingProductsResponse;
  createCheckoutSession(input: {
    userId: string;
    body: CreateCheckoutSessionRequest;
  }): Promise<CreateCheckoutSessionResponse>;
  handleWebhook(input: {
    payload: string;
    signature: string | null;
  }): Promise<BillingWebhookResponse>;
}

function createBillingService(deps: BillingServiceDeps): BillingService {
  return {
    balance: (input) => billingBalance(deps, input),
    transactions: (input) => billingTransactions(deps, input),
    products: () => billingProducts(deps),
    createCheckoutSession: (input) => createBillingCheckoutSession(deps, input),
    handleWebhook: (input) => handleBillingWebhook(deps, input),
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
