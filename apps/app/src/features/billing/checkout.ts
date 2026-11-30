import type { BillingSubscription, BillingTransaction } from "@meridian/contracts/protocol";

export const CHECKOUT_BASELINE_STORAGE_KEY = "meridian.billing.checkout-baseline";
export const CHECKOUT_RETURN_RECONCILE_INTERVAL_MS = 1_500;
export const CHECKOUT_RETURN_TIMEOUT_MS = 15_000;

export type CheckoutReturnStatus = "idle" | "reconciling" | "confirmed" | "timeout" | "unverified";

export type CheckoutHandoffKind = "checkout" | "portal";

export interface CheckoutBaseline {
  entryId: string;
  handoffKind: CheckoutHandoffKind;
  /** The Checkout session that buys extra credits; null for a plan, which Stripe's subscription confirms. */
  sessionId: string | null;
  /** Only on a handoff the previous build saved before sessions were kept: the arrival times it had already seen. */
  legacySeenAt?: string[];
}

function isHandoffKind(value: unknown): value is CheckoutHandoffKind {
  return value === "checkout" || value === "portal";
}

export function parseCheckoutReturn(search: string): "success" | "cancelled" | null {
  const value = new URLSearchParams(search).get("checkout");
  if (value === "success") return "success";
  if (value === "cancelled" || value === "canceled") return "cancelled";
  return null;
}

export function parseCheckoutBaseline(raw: string | null): CheckoutBaseline | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.entryId !== "string" || !isHandoffKind(parsed.handoffKind)) return null;
    const { entryId, handoffKind } = parsed;
    if (typeof parsed.sessionId === "string" || parsed.sessionId === null) {
      return { entryId, handoffKind, sessionId: parsed.sessionId };
    }
    // The previous build saved `amountUsd` and `transactionFingerprints` (`kind|createdAt|amountUsd`) instead of a session; keep reading it until those handoffs have all aged out
    if (parsed.amountUsd === null) return { entryId, handoffKind, sessionId: null };
    if (
      typeof parsed.amountUsd === "string" &&
      Array.isArray(parsed.transactionFingerprints) &&
      parsed.transactionFingerprints.every((entry) => typeof entry === "string")
    ) {
      return {
        entryId,
        handoffKind,
        sessionId: null,
        legacySeenAt: parsed.transactionFingerprints.map((entry: string) => entry.split("|")[1]),
      };
    }
    return null;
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

export function confirmedBySubscription(baseline: CheckoutBaseline): boolean {
  return baseline.sessionId === null && !baseline.legacySeenAt;
}

// A plan is confirmed by Stripe itself, the same read the plan card shows; extra credits by the ledger purchase their own Checkout session settled
export function isCheckoutConfirmed(
  baseline: CheckoutBaseline,
  evidence: { transactions?: BillingTransaction[]; subscription?: BillingSubscription | null },
): boolean {
  if (confirmedBySubscription(baseline)) {
    const subscription = evidence.subscription;
    return (
      subscription?.entryId === baseline.entryId &&
      (subscription.status === "active" || subscription.status === "trialing")
    );
  }
  const { legacySeenAt, sessionId } = baseline;
  return (evidence.transactions ?? []).some((transaction) =>
    legacySeenAt
      ? transaction.kind === "purchase" && !legacySeenAt.includes(transaction.createdAt)
      : transaction.checkoutSessionId === sessionId,
  );
}
