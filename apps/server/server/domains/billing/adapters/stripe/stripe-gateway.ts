import Stripe from "stripe";
import type { ChargeRefunds, StripeRefund } from "../../domain/credit-ledger.js";
import { millicreditsToStripeCents } from "../../domain/money.js";
import type {
  StripePaymentOrigin,
  StripePriceBinding,
} from "../../domain/stripe-webhook-grants.js";

export type StripeWebhookEvent = Stripe.Event;

export interface StripeBillingGateway {
  createCustomer(input: { userId: string }): Promise<{ id: string }>;
  createCheckoutSession(input: StripeCheckoutInput): Promise<{ id: string; url: string }>;
  createPortalSession(input: { customerId: string; returnUrl: string }): Promise<{ url: string }>;
  getLiveSubscription(customerId: string): Promise<{ id: string; status: string } | null>;
  getPriceBinding(priceId: string): Promise<StripePriceBinding>;
  getChargeRefundContext(
    object: Stripe.Charge | Stripe.Refund,
  ): Promise<(ChargeRefunds & { origin: StripePaymentOrigin | null }) | null>;
  constructWebhookEvent(input: { rawBody: string; signature: string }): StripeWebhookEvent;
}

export interface StripeCheckoutInput {
  customerId: string;
  userId: string;
  entry: { kind: "plan" } | { kind: "extra-usage"; grantMillicredits: string; catalogId: string };
  stripePriceId: string | null;
  successUrl: string;
  cancelUrl: string;
}

type StripeGatewayConfig = {
  secretKey: string;
  webhookSecret: string;
};

const LIVE_SUBSCRIPTION_STATUSES = new Set(["active", "past_due", "trialing"]);

function requirePlanPriceId(stripePriceId: string | null): string {
  if (!stripePriceId) throw new Error("Plan checkout requires a Stripe Price ID");
  return stripePriceId;
}

async function paymentOrigin(
  stripe: Stripe,
  paymentIntentId: string,
): Promise<StripePaymentOrigin | null> {
  const [session] = (
    await stripe.checkout.sessions.list({ payment_intent: paymentIntentId, limit: 1 })
  ).data;
  if (session) return { kind: "checkout-session", object: session };
  const [payment] = (
    await stripe.invoicePayments.list({
      payment: { type: "payment_intent", payment_intent: paymentIntentId },
      limit: 1,
    })
  ).data;
  const invoiceId =
    typeof payment?.invoice === "string" ? payment.invoice : (payment?.invoice?.id ?? null);
  if (!invoiceId) return null;
  const invoice = await stripe.invoices.retrieve(invoiceId);
  return invoice.status === "paid" ? { kind: "invoice", object: invoice } : null;
}

function refundObservation(refund: Stripe.Refund): StripeRefund {
  const { id, amount, status } = refund;
  switch (status) {
    case "pending":
    case "requires_action":
      return { id, amountMinor: amount, status: "pending" };
    case "succeeded":
      return { id, amountMinor: amount, status };
    case "failed":
    case "canceled":
      return { id, amountMinor: amount, status: "terminal" };
    default:
      throw new Error(`Unknown Stripe refund status: ${status}`);
  }
}

export function createStripeBillingGateway(config: StripeGatewayConfig): StripeBillingGateway {
  const stripe = new Stripe(config.secretKey, { apiVersion: "2026-10-28.endive" });

  return {
    async createCustomer(input) {
      const customer = await stripe.customers.create(
        { metadata: { userId: input.userId } },
        { idempotencyKey: `meridian_customer_${input.userId}` },
      );
      return { id: customer.id };
    },

    async createCheckoutSession(input) {
      const lineItem: Stripe.Checkout.SessionCreateParams.LineItem =
        input.entry.kind === "plan"
          ? { price: requirePlanPriceId(input.stripePriceId), quantity: 1 }
          : {
              price_data: {
                currency: "usd",
                product_data: { name: "Extra usage" },
                unit_amount: millicreditsToStripeCents(input.entry.grantMillicredits),
              },
              quantity: 1,
            };
      const owner = { userId: input.userId };
      const metadata =
        input.entry.kind === "plan"
          ? owner
          : {
              ...owner,
              grantMillicredits: input.entry.grantMillicredits,
              entryId: input.entry.catalogId,
            };
      const session = await stripe.checkout.sessions.create({
        mode: input.entry.kind === "plan" ? "subscription" : "payment",
        customer: input.customerId,
        line_items: [lineItem],
        success_url: input.successUrl,
        cancel_url: input.cancelUrl,
        client_reference_id: input.userId,
        metadata,
        subscription_data: input.entry.kind === "plan" ? { metadata: owner } : undefined,
      });
      if (!session.url) throw new Error("Stripe checkout session did not include a URL");
      return { id: session.id, url: session.url };
    },

    async createPortalSession(input) {
      const session = await stripe.billingPortal.sessions.create({
        customer: input.customerId,
        return_url: input.returnUrl,
      });
      return { url: session.url };
    },

    async getLiveSubscription(customerId) {
      const subscriptions = await stripe.subscriptions.list({
        customer: customerId,
        status: "all",
        limit: 100,
      });
      const subscription = subscriptions.data.find((candidate) =>
        LIVE_SUBSCRIPTION_STATUSES.has(candidate.status),
      );
      return subscription ? { id: subscription.id, status: subscription.status } : null;
    },

    async getPriceBinding(priceId) {
      const { metadata } = await stripe.prices.retrieve(priceId);
      const { entryId, grantMillicredits } = metadata;
      if (
        !entryId ||
        !grantMillicredits ||
        !/^[1-9]\d*$/.test(grantMillicredits) ||
        !Number.isSafeInteger(Number(grantMillicredits))
      ) {
        throw new Error(`Stripe Price ${priceId} is missing a valid credit grant binding`);
      }
      return { entryId, grantMillicredits };
    },

    async getChargeRefundContext(object) {
      const isRefund = object.object === "refund";
      const chargeRef = isRefund ? object.charge : object.id;
      const chargeId = typeof chargeRef === "string" ? chargeRef : chargeRef?.id;
      if (!chargeId) return null;

      const charge = await stripe.charges.retrieve(chargeId);
      const paymentIntentId =
        typeof charge.payment_intent === "string"
          ? charge.payment_intent
          : charge.payment_intent?.id;
      if (!paymentIntentId || charge.amount <= 0) return null;

      const refunds: StripeRefund[] = [];
      if (isRefund) {
        refunds.push(refundObservation(object));
      } else {
        for await (const refund of stripe.refunds.list({ charge: chargeId, limit: 100 })) {
          refunds.push(refundObservation(refund));
        }
      }
      return {
        chargedMinor: charge.amount,
        refunds,
        origin: await paymentOrigin(stripe, paymentIntentId),
      };
    },

    constructWebhookEvent(input) {
      return stripe.webhooks.constructEvent(input.rawBody, input.signature, config.webhookSecret);
    },
  };
}
