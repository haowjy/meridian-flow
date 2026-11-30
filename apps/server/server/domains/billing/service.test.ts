import { describe, expect, it, vi } from "vitest";
import type { StripeBillingGateway, StripeWebhookEvent } from "./adapters/stripe/stripe-gateway.js";
import { BillingRequestError, createInMemoryCreditLedger, ensureFreeTier } from "./index.js";
import { type BillingDomainDeps, createBillingDomain } from "./service.js";

function createMockStripeBillingGateway(): StripeBillingGateway {
  return {
    createCustomer: vi.fn(async () => ({ id: "cus_123" })),
    createCheckoutSession: vi.fn(async () => ({
      id: "cs_123",
      url: "https://stripe.test/checkout",
    })),
    createPortalSession: vi.fn(async () => ({ url: "https://stripe.test/portal" })),
    getLiveSubscription: vi.fn(async () => null),
    getChargeRefundContext: vi.fn(async () => ({ refunds: [], origin: null })),
    constructWebhookEvent: vi.fn((input) => JSON.parse(input.rawBody) as StripeWebhookEvent),
  };
}

function deps(input: Partial<BillingDomainDeps> = {}): BillingDomainDeps {
  const ledger = input.ledger ?? createInMemoryCreditLedger();
  return {
    ledger,
    stripeGateway: Object.hasOwn(input, "stripeGateway")
      ? (input.stripeGateway ?? null)
      : createMockStripeBillingGateway(),
    getOrCreateStripeCustomer: input.getOrCreateStripeCustomer ?? vi.fn(async () => "cus_123"),
    env: input.env ?? {
      MERIDIAN_APP_ORIGIN: "https://app.test",
      STRIPE_PRICE_PLAN_STANDARD: "price_standard",
      STRIPE_PRICE_PLAN_PREMIUM: "price_premium",
    },
  };
}

async function debit(ledger: ReturnType<typeof createInMemoryCreditLedger>, amount: string) {
  await ledger.debit({
    userId: "user-1",
    rootThreadId: "thread-1",
    threadId: "thread-1",
    turnId: "turn-1",
    millicredits: amount,
    usageEventId: `usage-${amount}-${crypto.randomUUID()}`,
  });
}

describe("billing service", () => {
  it("computes included usage percentage, usage mode, purchased USD, and canStartTurn", async () => {
    const ledger = createInMemoryCreditLedger();
    await ledger.grant({
      userId: "user-1",
      source: "subscription",
      amountMillicredits: "1000000",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      reason: "plan_standard",
    });
    await ledger.grant({ userId: "user-1", source: "stripe", amountMillicredits: "735000" });
    await debit(ledger, "250000");

    await expect(
      createBillingDomain(deps({ ledger })).service.balance({ userId: "user-1" }),
    ).resolves.toEqual({
      purchasedBalanceUsd: "7.35",
      canStartTurn: true,
      includedUsage: { mode: "subscription", remainingPercent: 75, overBudget: false },
    });
  });

  it("adds free included usage alongside purchased-only balance", async () => {
    const ledger = createInMemoryCreditLedger();
    await ledger.grant({ userId: "user-1", source: "stripe", amountMillicredits: "500000" });

    await expect(
      createBillingDomain(deps({ ledger })).service.balance({ userId: "user-1" }),
    ).resolves.toEqual({
      purchasedBalanceUsd: "5",
      canStartTurn: true,
      includedUsage: { mode: "free", remainingPercent: 100, overBudget: false },
    });
  });

  it("blocks new turns at exactly zero balance", async () => {
    const ledger = createInMemoryCreditLedger();
    await ledger.grant({
      userId: "user-1",
      source: "subscription",
      amountMillicredits: "500000",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      reason: "plan_standard",
    });
    await debit(ledger, "500000");

    await expect(
      createBillingDomain(deps({ ledger })).service.balance({ userId: "user-1" }),
    ).resolves.toMatchObject({
      canStartTurn: false,
    });
  });

  it("uses only free-tier grants as free included usage and can exceed 100% with debt", async () => {
    const ledger = createInMemoryCreditLedger();
    await ledger.grant({
      userId: "user-1",
      source: "free",
      amountMillicredits: "200000",
      reason: "free_tier_user-1_2026-06-01",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    await debit(ledger, "250000");

    await expect(
      createBillingDomain(deps({ ledger })).service.balance({ userId: "user-1" }),
    ).resolves.toMatchObject({
      canStartTurn: false,
      includedUsage: { mode: "free", remainingPercent: 0, overBudget: true },
    });
  });

  it("does not let manual grants displace free included usage", async () => {
    const ledger = createInMemoryCreditLedger();
    await ledger.grant({
      userId: "user-1",
      source: "manual",
      amountMillicredits: "200000",
      reason: "support_adjustment",
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    await expect(
      createBillingDomain(deps({ ledger })).service.balance({ userId: "user-1" }),
    ).resolves.toMatchObject({
      canStartTurn: true,
      includedUsage: { mode: "free", remainingPercent: 100, overBudget: false },
    });
  });

  it("ensures free tier on balance and transaction reads and maps transactions to USD", async () => {
    const ledger = createInMemoryCreditLedger();
    await ledger.grant({ userId: "user-1", source: "stripe", amountMillicredits: "500000" });
    await debit(ledger, "12345");

    const billingDeps = deps({ ledger });
    const txs = await createBillingDomain(billingDeps).service.transactions({ userId: "user-1" });

    expect(txs.usage.totalConsumedUsd).toBe("0.12345");
    expect(txs.transactions.map((tx) => tx.amountUsd)).toContain("-0.12345");
    await expect(
      createBillingDomain(billingDeps).service.balance({ userId: "user-1" }),
    ).resolves.toMatchObject({
      includedUsage: { mode: "free", remainingPercent: 100, overBudget: false },
    });
  });

  it("creates checkout sessions and sends active subscribers to the portal", async () => {
    const gateway = createMockStripeBillingGateway();
    const billingDeps = deps({ stripeGateway: gateway });

    await expect(
      createBillingDomain(billingDeps).service.createCheckoutSession({
        userId: "user-1",
        body: {
          entryId: "plan_standard",
          successUrl: "https://app.test/success",
          cancelUrl: "https://app.test/billing",
        },
      }),
    ).resolves.toEqual({
      kind: "checkout",
      sessionId: "cs_123",
      url: "https://stripe.test/checkout",
    });
    expect(gateway.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({ stripePriceId: "price_standard" }),
    );

    vi.mocked(gateway.getLiveSubscription).mockResolvedValueOnce({ id: "sub_1", status: "active" });
    await expect(
      createBillingDomain(billingDeps).service.createCheckoutSession({
        userId: "user-1",
        body: {
          entryId: "plan_standard",
          successUrl: "https://app.test/success",
          cancelUrl: "https://app.test/billing",
        },
      }),
    ).resolves.toEqual({ kind: "portal", url: "https://stripe.test/portal" });
  });

  it("creates extra-usage checkout from arbitrary in-range amountUsd", async () => {
    const gateway = createMockStripeBillingGateway();
    const billingDeps = deps({ stripeGateway: gateway });

    await createBillingDomain(billingDeps).service.createCheckoutSession({
      userId: "user-1",
      body: {
        entryId: "extra_usage",
        amountUsd: "23.00",
        successUrl: "https://app.test/success",
        cancelUrl: "https://app.test/billing",
      },
    });
    expect(gateway.createCheckoutSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entry: expect.objectContaining({ kind: "extra-usage", grantMillicredits: "2300000" }),
        stripePriceId: null,
      }),
    );

    await createBillingDomain(billingDeps).service.createCheckoutSession({
      userId: "user-1",
      body: {
        entryId: "extra_usage",
        amountUsd: "7.50",
        successUrl: "https://app.test/success",
        cancelUrl: "https://app.test/billing",
      },
    });
    expect(gateway.createCheckoutSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        entry: expect.objectContaining({ kind: "extra-usage", grantMillicredits: "750000" }),
        stripePriceId: null,
      }),
    );
  });

  it("rejects checkout without Stripe and unknown entries", async () => {
    await expect(
      createBillingDomain(deps({ stripeGateway: null })).service.createCheckoutSession({
        userId: "user-1",
        body: {
          entryId: "plan_standard",
          successUrl: "https://app.test/ok",
          cancelUrl: "https://app.test/ok",
        },
      }),
    ).rejects.toThrow();
    await expect(
      createBillingDomain(deps()).service.createCheckoutSession({
        userId: "user-1",
        body: {
          entryId: "plan_free",
          successUrl: "https://app.test/ok",
          cancelUrl: "https://app.test/ok",
        },
      }),
    ).rejects.toThrow();
  });

  it("rejects checkout for unavailable catalog entries before Stripe customer provisioning", async () => {
    const getOrCreateStripeCustomer = vi.fn(async () => "cus_123");
    await expect(
      createBillingDomain(
        deps({
          env: {
            MERIDIAN_APP_ORIGIN: "https://app.test",
            STRIPE_PRICE_PLAN_STANDARD: "price_standard",
          },
          getOrCreateStripeCustomer,
        }),
      ).service.createCheckoutSession({
        userId: "user-1",
        body: {
          entryId: "plan_premium",
          successUrl: "https://app.test/ok",
          cancelUrl: "https://app.test/ok",
        },
      }),
    ).rejects.toThrow("Billing entry is not available for checkout");
    expect(getOrCreateStripeCustomer).not.toHaveBeenCalled();
  });

  it("rejects invalid extra-usage amountUsd at the route core", async () => {
    await expect(
      createBillingDomain(deps()).service.createCheckoutSession({
        userId: "user-1",
        body: {
          entryId: "extra_usage",
          successUrl: "https://app.test/ok",
          cancelUrl: "https://app.test/ok",
        },
      }),
    ).rejects.toThrow("amountUsd is required");

    const invalidAmounts = [
      ["4.99", "amountUsd must be at least 5.00"],
      ["0", "amountUsd must be positive"],
      ["abc", "amountUsd must be a positive USD decimal with at most 2 decimal places"],
      ["600.00", "amountUsd must be at most 500.00"],
    ] as const;

    for (const [amountUsd, message] of invalidAmounts) {
      await expect(
        createBillingDomain(deps()).service.createCheckoutSession({
          userId: "user-1",
          body: {
            entryId: "extra_usage",
            amountUsd,
            successUrl: "https://app.test/ok",
            cancelUrl: "https://app.test/ok",
          },
        }),
      ).rejects.toThrow(message);
    }
  });

  it("handles webhook grants idempotently through the ledger", async () => {
    const ledger = createInMemoryCreditLedger();
    const billingDeps = deps({ ledger });
    const payload = JSON.stringify({
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_1",
          mode: "payment",
          payment_status: "paid",
          metadata: { userId: "user-1", grantMillicredits: "500000" },
        },
      },
    });

    await expect(
      createBillingDomain(billingDeps).service.handleWebhook({ payload, signature: "sig" }),
    ).resolves.toEqual({
      received: true,
    });
    await createBillingDomain(billingDeps).service.handleWebhook({ payload, signature: "sig" });
    expect(await ledger.getBalance({ userId: "user-1" })).toBe("500000");
  });
  it("rejects checkout return URLs outside the app origin before calling Stripe", async () => {
    const getOrCreateStripeCustomer = vi.fn(async () => "cus_123");
    const service = createBillingDomain(deps({ getOrCreateStripeCustomer })).service;
    for (const url of ["https://evil.test/ok", "//evil.test", "javascript:alert(1)", "not a url"]) {
      await expect(
        service.createCheckoutSession({
          userId: "user-1",
          body: { entryId: "plan_standard", successUrl: url, cancelUrl: "https://app.test/ok" },
        }),
      ).rejects.toBeInstanceOf(BillingRequestError);
    }
    expect(getOrCreateStripeCustomer).not.toHaveBeenCalled();
  });

  describe("refunds and cancelled subscriptions", () => {
    const session = {
      id: "cs_1",
      mode: "payment",
      payment_status: "paid",
      metadata: { userId: "user-1", grantMillicredits: "1000000", entryId: "extra_usage" },
    };
    const charge = { id: "ch_1", amount: 1000, payment_intent: "pi_1" };

    async function setup(refunds: { id: string; amount: number }[]) {
      const ledger = createInMemoryCreditLedger();
      const stripeGateway = createMockStripeBillingGateway();
      vi.mocked(stripeGateway.getChargeRefundContext).mockImplementation(async () => ({
        refunds,
        origin: { kind: "checkout-session", object: session },
      }));
      const service = createBillingDomain(deps({ ledger, stripeGateway })).service;
      const send = (type: string, object: unknown) =>
        service.handleWebhook({
          payload: JSON.stringify({ type, data: { object } }),
          signature: "sig",
        });
      await send("checkout.session.completed", session);
      return { ledger, send };
    }

    it("takes back the refunded share once, however often Stripe redelivers", async () => {
      const { ledger, send } = await setup([{ id: "re_1", amount: 250 }]);
      await send("charge.refunded", charge);
      await send("charge.refunded", charge);
      await expect(ledger.getBalance({ userId: "user-1" })).resolves.toBe("750000");
    });

    it("caps the revoke at what is unspent and never goes negative", async () => {
      const { ledger, send } = await setup([{ id: "re_1", amount: 1000 }]);
      await debit(ledger, "900000");
      await send("charge.refunded", charge);
      await expect(ledger.getBalance({ userId: "user-1" })).resolves.toBe("0");
    });

    it("sums several partial refunds of one charge", async () => {
      const { ledger, send } = await setup([
        { id: "re_1", amount: 100 },
        { id: "re_2", amount: 300 },
      ]);
      await send("charge.refunded", charge);
      await expect(ledger.getBalance({ userId: "user-1" })).resolves.toBe("600000");
    });

    it("expires the cancelled subscription's lot so entitlement falls back to the free grant", async () => {
      const ledger = createInMemoryCreditLedger();
      await ledger.grant({
        userId: "user-1",
        source: "subscription",
        amountMillicredits: "1000000",
        stripeIdempotencyId: "il_1",
        expiresAt: new Date(Date.now() + 86_400_000),
        metadata: { subscriptionId: "sub_1" },
      });
      const service = createBillingDomain(deps({ ledger })).service;
      await service.handleWebhook({
        payload: JSON.stringify({
          type: "customer.subscription.deleted",
          data: { object: { id: "sub_1", metadata: { userId: "user-1" } } },
        }),
        signature: "sig",
      });
      await expect(
        ledger.hasUnexpiredLot({ userId: "user-1", source: "subscription" }),
      ).resolves.toBe(false);
      await ensureFreeTier(ledger, "user-1");
      await expect(ledger.hasUnexpiredLot({ userId: "user-1", source: "free" })).resolves.toBe(
        true,
      );
    });
  });
});
