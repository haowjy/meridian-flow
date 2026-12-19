import type { BillingPlanPriceBinding } from "./catalog.js";
import type { CreditGrantInput, StripeGrantReference, SubscriptionEnd } from "./credit-ledger.js";

export interface StripeWebhookEventLike {
  id?: string;
  type: string;
  created?: number;
  data: { object: unknown };
}

type MetadataLike = Record<string, string> | null | undefined;

type CheckoutSessionLike = {
  id?: string;
  mode?: string | null;
  payment_status?: string | null;
  metadata?: MetadataLike;
};

type InvoiceLineLike = {
  id?: string | null;
  period?: { start?: number | null; end?: number | null } | null;
  subscription?: string | { id?: string | null } | null;
  price?: { id?: string | null } | null;
  plan?: { id?: string | null } | null;
  pricing?: { price_details?: { price?: string | null } | null } | null;
  parent?: {
    subscription_item_details?: {
      subscription?: string | { id?: string | null } | null;
      proration?: boolean | null;
    } | null;
    invoice_item_details?: {
      subscription?: string | { id?: string | null } | null;
      proration?: boolean | null;
    } | null;
  } | null;
};

type InvoiceLike = {
  id?: string;
  billing_reason?: string | null;
  metadata?: MetadataLike;
  collection_method?: string | null;
  parent?: {
    subscription_details?: {
      subscription?: string | { id?: string | null } | null;
      metadata?: MetadataLike;
    } | null;
  } | null;
  lines?: { data?: InvoiceLineLike[] } | null;
};

type StripeGrantOrigin = StripeGrantReference &
  (
    | { source: "stripe"; amountMillicredits: string }
    | {
        source: "subscription";
        priceId: string | null;
        expiresAt: string;
        stripeSubscriptionId: string | null;
      }
  );

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function metadataString(metadata: MetadataLike, key: string): string | null {
  const value = metadata?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function grantMetadata(
  metadata: MetadataLike,
): { userId: string; grantMillicredits: string } | null {
  const userId = metadataString(metadata, "userId");
  const grantMillicredits = metadataString(metadata, "grantMillicredits");
  return userId && grantMillicredits ? { userId, grantMillicredits } : null;
}

function objectId(value: string | { id?: string | null } | null | undefined): string | null {
  if (typeof value === "string") return value;
  return value?.id ?? null;
}

function subscriptionIdFromLine(line: InvoiceLineLike): string | null {
  return objectId(
    line.subscription ??
      line.parent?.subscription_item_details?.subscription ??
      line.parent?.invoice_item_details?.subscription,
  );
}

function subscriptionIdFromInvoice(invoice: InvoiceLike): string | null {
  return objectId(invoice.parent?.subscription_details?.subscription);
}

function isProrationLine(line: InvoiceLineLike): boolean {
  return Boolean(
    line.parent?.subscription_item_details?.proration ??
      line.parent?.invoice_item_details?.proration,
  );
}

function subscriptionGrantLine(invoice: InvoiceLike): InvoiceLineLike | null {
  const subscriptionId = subscriptionIdFromInvoice(invoice);
  const candidates = (invoice.lines?.data ?? []).filter((line) => {
    if (!line.period?.start || !line.period.end) return false;
    const lineSubscriptionId = subscriptionIdFromLine(line);
    if (!subscriptionId) return Boolean(lineSubscriptionId);
    return lineSubscriptionId === subscriptionId;
  });
  return candidates.find((line) => !isProrationLine(line)) ?? null;
}

function priceIdFromLine(line: InvoiceLineLike): string | null {
  return line.pricing?.price_details?.price ?? line.price?.id ?? line.plan?.id ?? null;
}

function isoFromStripeSeconds(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function checkoutSession(value: unknown): CheckoutSessionLike | null {
  const candidate = record(value);
  if (!candidate) return null;
  return candidate as CheckoutSessionLike;
}

function invoice(value: unknown): InvoiceLike | null {
  const candidate = record(value);
  if (!candidate) return null;
  return candidate as InvoiceLike;
}

export type StripePaymentOrigin =
  | { kind: "checkout-session"; object: unknown }
  | { kind: "invoice"; object: unknown };

export function isSubscriptionCreateInvoice(object: unknown): boolean {
  return invoice(object)?.billing_reason === "subscription_create";
}

export function resolveStripeGrantOrigin(origin: StripePaymentOrigin): StripeGrantOrigin | null {
  if (origin.kind === "checkout-session") {
    const session = checkoutSession(origin.object);
    if (session?.mode !== "payment" || session.payment_status !== "paid" || !session.id)
      return null;
    const metadata = grantMetadata(session.metadata);
    return metadata
      ? {
          userId: metadata.userId,
          stripeGrantId: session.id,
          source: "stripe",
          amountMillicredits: metadata.grantMillicredits,
        }
      : null;
  }

  const paidInvoice = invoice(origin.object);
  if (!paidInvoice || paidInvoice.collection_method === "send_invoice") return null;
  const metadata = paidInvoice.parent?.subscription_details?.metadata ?? paidInvoice.metadata;
  const userId = metadataString(metadata, "userId");
  if (!userId) return null;
  const line = subscriptionGrantLine(paidInvoice);
  if (!line?.id || !line.period?.end) return null;
  return {
    userId,
    stripeGrantId: line.id,
    source: "subscription",
    priceId: priceIdFromLine(line),
    expiresAt: isoFromStripeSeconds(line.period.end),
    stripeSubscriptionId: subscriptionIdFromLine(line),
  };
}

export function resolvePaymentGrant(
  origin: StripeGrantOrigin,
  planPrices: ReadonlyMap<string, BillingPlanPriceBinding>,
): CreditGrantInput {
  if (origin.source === "stripe") return origin;
  const { priceId, ...input } = origin;
  if (!priceId) throw new Error("Stripe subscription invoice line is missing a price ID");
  const binding = planPrices.get(priceId);
  if (!binding) throw new Error(`Missing Stripe Price binding: ${priceId}`);
  return {
    ...input,
    amountMillicredits: binding.grantMillicredits,
    metadata: { entryId: binding.entryId },
  };
}

export function subscriptionOf(event: StripeWebhookEventLike): SubscriptionEnd | null {
  const subscription = record(event.data.object);
  const subscriptionId = subscription?.id;
  const userId = metadataString(subscription?.metadata as MetadataLike, "userId");
  if (typeof subscriptionId !== "string" || !userId) return null;
  const endedAt = subscription?.ended_at ?? event.created;
  if (typeof endedAt !== "number") throw new Error("Stripe subscription deletion has no end time");
  return { userId, subscriptionId, endedAt: new Date(endedAt * 1000) };
}
