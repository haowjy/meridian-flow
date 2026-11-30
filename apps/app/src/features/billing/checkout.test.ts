import type {
  BillingSubscription,
  BillingTransaction,
  CreateCheckoutSessionRequest,
} from "@meridian/contracts/protocol";
import { describe, expect, it } from "vitest";
import { checkoutBaselineFrom, isCheckoutConfirmed, parseCheckoutBaseline } from "./checkout";

const purchase = (credits: number, createdAt = "2026-09-02T00:00:00.000Z"): BillingTransaction => ({
  kind: "purchase",
  label: "Extra credits",
  credits,
  createdAt,
});

const existingPurchase = purchase(1000, "2026-09-01T00:00:00.000Z");
const grant = (createdAt = "2026-09-02T00:00:00.000Z"): BillingTransaction => ({
  kind: "grant",
  label: "Monthly credits",
  credits: 500,
  createdAt,
});

const extraRequest: CreateCheckoutSessionRequest = {
  entryId: "extra",
  amountUsd: "10.00",
  successUrl: "https://app.test/billing?checkout=success",
  cancelUrl: "https://app.test/billing?checkout=cancelled",
};

const planRequest: CreateCheckoutSessionRequest = {
  ...extraRequest,
  entryId: "plan-a",
  amountUsd: undefined,
};

describe("parseCheckoutBaseline", () => {
  it("rejects missing, malformed, and partial records", () => {
    expect(parseCheckoutBaseline(null)).toBeNull();
    expect(parseCheckoutBaseline("{")).toBeNull();
    expect(parseCheckoutBaseline(JSON.stringify({ entryId: "extra" }))).toBeNull();
    expect(
      parseCheckoutBaseline(
        JSON.stringify({
          entryId: "extra",
          credits: null,
          handoffKind: "checkout",
          transactionFingerprints: [1],
        }),
      ),
    ).toBeNull();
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
  it("confirms extra usage on a new purchase with the credits the amount buys", () => {
    const baseline = checkoutBaselineFrom([], extraRequest, "checkout", 1000);
    expect(isCheckoutConfirmed(baseline, { transactions: [] })).toBe(false);
    expect(isCheckoutConfirmed(baseline, { transactions: [purchase(1000)] })).toBe(true);
  });

  it("does not confirm a purchase whose credits differ from the request", () => {
    const baseline = checkoutBaselineFrom([], extraRequest, "checkout", 1000);
    expect(isCheckoutConfirmed(baseline, { transactions: [purchase(2500)] })).toBe(false);
  });

  it("does not confirm a pre-existing purchase already in the baseline", () => {
    const baseline = checkoutBaselineFrom([existingPurchase], extraRequest, "checkout", 1000);
    expect(isCheckoutConfirmed(baseline, { transactions: [existingPurchase] })).toBe(false);
  });

  it("does not confirm extra usage from a new grant", () => {
    const baseline = checkoutBaselineFrom([], extraRequest, "checkout", 1000);
    expect(isCheckoutConfirmed(baseline, { transactions: [grant()] })).toBe(false);
  });

  it("confirms a plan once Stripe reports that plan active", () => {
    const baseline = checkoutBaselineFrom([], planRequest, "checkout", null);
    expect(isCheckoutConfirmed(baseline, { subscription: null })).toBe(false);
    expect(isCheckoutConfirmed(baseline, { subscription: subscription("plan-b") })).toBe(false);
    expect(
      isCheckoutConfirmed(baseline, { subscription: subscription("plan-a", "incomplete") }),
    ).toBe(false);
    expect(isCheckoutConfirmed(baseline, { subscription: subscription("plan-a") })).toBe(true);
  });
});
