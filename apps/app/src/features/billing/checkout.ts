import type {
  BillingSubscription,
  BillingTransaction,
  CreateCheckoutSessionRequest,
} from "@meridian/contracts/protocol";

export const CHECKOUT_BASELINE_STORAGE_KEY = "meridian.billing.checkout-baseline";
export const CHECKOUT_RETURN_RECONCILE_INTERVAL_MS = 1_500;
export const CHECKOUT_RETURN_TIMEOUT_MS = 15_000;

export type CheckoutReturnStatus = "idle" | "reconciling" | "confirmed" | "timeout" | "unverified";

export type CheckoutHandoffKind = "checkout" | "portal";

export interface CheckoutBaseline {
  entryId: string;
  /** Credits the checkout buys; null for a plan. */
  credits: number | null;
  handoffKind: CheckoutHandoffKind;
  transactionFingerprints: string[];
}

function isHandoffKind(value: unknown): value is CheckoutHandoffKind {
  return value === "checkout" || value === "portal";
}

export function transactionFingerprint(transaction: BillingTransaction): string {
  return `${transaction.kind}|${transaction.createdAt}|${transaction.credits}`;
}

export function parseCheckoutReturn(search: string): "success" | "cancelled" | null {
  const value = new URLSearchParams(search).get("checkout");
  if (value === "success") return "success";
  if (value === "cancelled" || value === "canceled") return "cancelled";
  return null;
}

export function checkoutBaselineFrom(
  transactions: BillingTransaction[],
  request: CreateCheckoutSessionRequest,
  handoffKind: CheckoutHandoffKind,
  credits: number | null,
): CheckoutBaseline {
  return {
    entryId: request.entryId,
    credits,
    handoffKind,
    transactionFingerprints: transactions.map(transactionFingerprint),
  };
}

export function parseCheckoutBaseline(raw: string | null): CheckoutBaseline | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CheckoutBaseline>;
    if (
      typeof parsed.entryId !== "string" ||
      (parsed.credits !== null && typeof parsed.credits !== "number") ||
      !isHandoffKind(parsed.handoffKind) ||
      !Array.isArray(parsed.transactionFingerprints) ||
      !parsed.transactionFingerprints.every((entry) => typeof entry === "string")
    ) {
      return null;
    }
    return {
      entryId: parsed.entryId,
      credits: parsed.credits ?? null,
      handoffKind: parsed.handoffKind,
      transactionFingerprints: parsed.transactionFingerprints,
    };
  } catch {
    return null;
  }
}

export function checkoutStorage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function readCheckoutBaseline(storage: Storage | null): CheckoutBaseline | null {
  return parseCheckoutBaseline(storage?.getItem(CHECKOUT_BASELINE_STORAGE_KEY) ?? null);
}

export function writeCheckoutBaseline(storage: Storage | null, baseline: CheckoutBaseline): void {
  storage?.setItem(CHECKOUT_BASELINE_STORAGE_KEY, JSON.stringify(baseline));
}

export function clearCheckoutBaseline(storage: Storage | null): void {
  storage?.removeItem(CHECKOUT_BASELINE_STORAGE_KEY);
}

// A plan is confirmed by Stripe itself, the same read the plan card shows; extra usage by its new ledger purchase
export function isCheckoutConfirmed(
  baseline: CheckoutBaseline,
  evidence: { transactions?: BillingTransaction[]; subscription?: BillingSubscription | null },
): boolean {
  const { credits } = baseline;
  if (credits === null) {
    const subscription = evidence.subscription;
    return (
      subscription?.entryId === baseline.entryId &&
      (subscription.status === "active" || subscription.status === "trialing")
    );
  }
  const known = new Set(baseline.transactionFingerprints);
  return (evidence.transactions ?? []).some(
    (transaction) =>
      transaction.kind === "purchase" &&
      transaction.credits === credits &&
      !known.has(transactionFingerprint(transaction)),
  );
}
