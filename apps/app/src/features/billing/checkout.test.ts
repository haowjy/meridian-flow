import type { BillingSubscription, BillingTransaction } from "@meridian/contracts/protocol";
import { describe, expect, it } from "vitest";
import { type CheckoutBaseline, isCheckoutConfirmed, parseCheckoutBaseline } from "./checkout";

const purchase = (
  checkoutSessionId: string | null,
  createdAt = "2026-09-02T00:00:00.000Z",
): BillingTransaction => ({
  kind: "purchase",
  label: "Extra credits",
  checkoutSessionId,
  credits: 1000,
  createdAt,
});

const grant = (): BillingTransaction => ({
  kind: "grant",
  label: "Monthly credits",
  checkoutSessionId: null,
  credits: 500,
  createdAt: "2026-09-02T00:00:00.000Z",
});

const extraBaseline: CheckoutBaseline = {
  entryId: "extra",
  handoffKind: "checkout",
  sessionId: "cs_paid",
};
const planBaseline: CheckoutBaseline = { ...extraBaseline, entryId: "plan-a", sessionId: null };

describe("parseCheckoutBaseline", () => {
  it("rejects missing, malformed, and partial records", () => {
    expect(parseCheckoutBaseline(null)).toBeNull();
    expect(parseCheckoutBaseline("{")).toBeNull();
    expect(parseCheckoutBaseline(JSON.stringify({ entryId: "extra" }))).toBeNull();
    expect(
      parseCheckoutBaseline(
        JSON.stringify({ entryId: "extra", handoffKind: "checkout", sessionId: 7 }),
      ),
    ).toBeNull();
  });

  it("reads a handoff the previous build saved", () => {
    expect(
      parseCheckoutBaseline(
        JSON.stringify({
          entryId: "plan-a",
          amountUsd: null,
          handoffKind: "checkout",
          transactionFingerprints: [],
        }),
      ),
    ).toEqual(planBaseline);
    expect(
      parseCheckoutBaseline(
        JSON.stringify({
          entryId: "extra",
          amountUsd: "10.00",
          handoffKind: "checkout",
          transactionFingerprints: ["purchase|2026-09-01T00:00:00.000Z|10.00"],
        }),
      ),
    ).toEqual({ ...extraBaseline, sessionId: null, legacySeenAt: ["2026-09-01T00:00:00.000Z"] });
  });
});

const subscription = (
  entryId: string,
  status: BillingSubscription["status"] = "active",
): BillingSubscription => ({
  entryId,
  status,
  ending: false,
  periodEnd: "2026-10-02T00:00:00.000Z",
});

describe("isCheckoutConfirmed", () => {
  it("confirms extra credits when their own Checkout session settled", () => {
    expect(isCheckoutConfirmed(extraBaseline, { transactions: [] })).toBe(false);
    expect(isCheckoutConfirmed(extraBaseline, { transactions: [purchase("cs_other")] })).toBe(
      false,
    );
    expect(isCheckoutConfirmed(extraBaseline, { transactions: [grant()] })).toBe(false);
    expect(
      isCheckoutConfirmed(extraBaseline, {
        transactions: [purchase("cs_other"), purchase("cs_paid")],
      }),
    ).toBe(true);
  });

  it("confirms a handoff saved by the previous build on a purchase it had not seen", () => {
    const legacy = {
      ...extraBaseline,
      sessionId: null,
      legacySeenAt: ["2026-09-01T00:00:00.000Z"],
    };
    expect(
      isCheckoutConfirmed(legacy, { transactions: [purchase(null, "2026-09-01T00:00:00.000Z")] }),
    ).toBe(false);
    expect(isCheckoutConfirmed(legacy, { transactions: [purchase("cs_paid")] })).toBe(true);
  });

  it("confirms a plan once Stripe reports that plan active", () => {
    const baseline = planBaseline;
    expect(isCheckoutConfirmed(baseline, { subscription: null })).toBe(false);
    expect(isCheckoutConfirmed(baseline, { subscription: subscription("plan-b") })).toBe(false);
    expect(
      isCheckoutConfirmed(baseline, { subscription: subscription("plan-a", "incomplete") }),
    ).toBe(false);
    expect(isCheckoutConfirmed(baseline, { subscription: subscription("plan-a") })).toBe(true);
  });
});
