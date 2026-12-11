import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import type {
  BillingCatalogEntry,
  BillingPlanEntry,
  BillingPlanId,
  BillingSubscription,
  BillingTransaction,
  CreateCheckoutSessionRequest,
} from "@meridian/contracts/protocol";
import { Link, useNavigate } from "@tanstack/react-router";
import { AlertCircle, ArrowLeft } from "lucide-react";
import { type ReactNode, useCallback } from "react";
import {
  useBillingProducts,
  useBillingSubscription,
  useBillingTransactions,
  useCreateCheckoutSession,
  useCreatePortalSession,
} from "@/client/query/useBilling";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import { i18n } from "@/lib/i18n";
import { formatUsd } from "./amount";
import { ByoUsageList } from "./ByoUsageList";
import { CheckoutReturnNotice } from "./CheckoutReturnNotice";
import { type CheckoutBaseline, checkoutStorage, writeCheckoutBaseline } from "./checkout";
import { ExtraUsagePicker } from "./ExtraUsagePicker";
import { formatCredits, formatCreditsDelta } from "./format";
import { UsageCard } from "./UsageCard";
import { useCheckoutReturn } from "./useCheckoutReturn";

function returnUrl(path: string): string {
  if (typeof window === "undefined") return path;
  return new URL(path, window.location.origin).toString();
}

function baseCheckoutRequest(entry: BillingCatalogEntry): CreateCheckoutSessionRequest {
  return {
    entryId: entry.id,
    successUrl: returnUrl("/billing?checkout=success"),
    cancelUrl: returnUrl("/billing?checkout=cancelled"),
  };
}

export function BillingPage() {
  const products = useBillingProducts();
  const subscriptionQuery = useBillingSubscription();
  const transactions = useBillingTransactions();
  const navigate = useNavigate();

  const clearReturnParam = useCallback(() => {
    void navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => {
        const next = { ...prev };
        delete next.checkout;
        return next;
      },
      replace: true,
    });
  }, [navigate]);

  const stripeConfigured = products.data?.stripeConfigured ?? false;
  const entries = products.data?.entries ?? [];

  const planEntries = entries.filter((entry) => entry.kind === "plan");
  const extraEntry = entries.find((entry) => entry.kind === "extra-usage");

  const checkout = useCreateCheckoutSession({
    onHandoff: ({ session, request }, isCurrent) => {
      const baseline: CheckoutBaseline = {
        entryId: request.entryId,
        handoffKind: session.kind,
        sessionId: session.kind === "checkout" && request.amountUsd ? session.sessionId : null,
      };
      if (!isCurrent()) return;
      writeCheckoutBaseline(checkoutStorage(), baseline);
    },
  });
  const checkoutReturn = useCheckoutReturn({ clearReturnParam });
  const subscription = subscriptionQuery.data?.subscription;
  const currentEntry = subscription
    ? planEntries.find((entry) => entry.id === subscription.entryId)
    : undefined;

  const request = checkout.variables;
  const pendingEntryId = checkout.isPending ? request?.entryId : undefined;
  const failedEntryId = checkout.isError ? request?.entryId : undefined;
  const failureMessage = checkout.error instanceof Error ? checkout.error.message : null;

  const errorFor = (entryId: string): string | null =>
    failedEntryId === entryId ? failureMessage : null;
  const retry = () => {
    if (request) checkout.mutate(request);
  };
  const retryPlans = () => {
    if (products.isError) void products.refetch();
    if (subscriptionQuery.isError) void subscriptionQuery.refetch();
  };

  return (
    <main className="h-full overflow-y-auto bg-background text-foreground">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-8 px-6 py-8">
        <Link
          to="/"
          className="focus-ring inline-flex w-fit items-center gap-2 rounded-md text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeft className="size-4" aria-hidden />
          <Trans>Back to workspace</Trans>
        </Link>

        <header className="space-y-2">
          <p className={role.groupLabel}>
            <Trans>Settings</Trans>
          </p>
          <h1 className={role.pageHeading}>
            <Trans>Billing</Trans>
          </h1>
        </header>

        <CheckoutReturnNotice status={checkoutReturn} />

        <UsageCard variant="full" />

        <section className="space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className={role.sectionHeading}>
              <Trans>Plans</Trans>
            </h2>
            {products.data && !stripeConfigured ? (
              <p className="text-sm text-muted-foreground">
                <Trans>Checkout unavailable.</Trans>
              </p>
            ) : null}
            {products.isError || subscriptionQuery.isError ? (
              <InlineErrorRow message={<Trans>Couldn’t load plans.</Trans>} onRetry={retryPlans} />
            ) : null}
          </div>
          {subscription && !currentEntry ? (
            <article className="surface-card p-4">
              <p className="font-medium">
                <Trans>Your plan</Trans>
              </p>
              <ManagePlan subscription={subscription} />
            </article>
          ) : null}
          <div className="grid gap-3 md:grid-cols-2">
            {planEntries.map((entry) => (
              <PlanCard key={entry.id} entry={entry} current={entry === currentEntry}>
                {subscription ? (
                  entry === currentEntry ? (
                    <ManagePlan subscription={subscription} />
                  ) : null
                ) : (
                  <SubscribeButton
                    entry={entry}
                    waiting={!subscriptionQuery.isSuccess}
                    pending={pendingEntryId === entry.id}
                    errorMessage={errorFor(entry.id)}
                    onRetry={retry}
                    onCheckout={(body) => checkout.mutate(body)}
                  />
                )}
              </PlanCard>
            ))}
            {products.data && planEntries.length === 0 ? (
              <p className={role.emptyLine}>
                <Trans>No plans available.</Trans>
              </p>
            ) : null}
          </div>
        </section>

        {extraEntry ? (
          <section className="space-y-3">
            <div className="space-y-1">
              <h2 className={role.sectionHeading}>
                <Trans>Extra credits</Trans>
              </h2>
            </div>
            <article className="surface-card p-5">
              <ExtraUsagePicker
                amountOptions={extraEntry.amountOptions}
                disabled={!extraEntry.checkoutAvailable}
                pending={pendingEntryId === extraEntry.id}
                errorMessage={errorFor(extraEntry.id)}
                onRetry={retry}
                onPurchase={(amountUsd) =>
                  checkout.mutate({ ...baseCheckoutRequest(extraEntry), amountUsd })
                }
              />
            </article>
          </section>
        ) : null}

        <section className="surface-card p-5">
          <h2 className={role.sectionHeading}>
            <Trans>Recent activity</Trans>
          </h2>
          {transactions.isError ? (
            <InlineErrorRow
              className="mt-3 px-0"
              message={<Trans>Couldn’t load activity.</Trans>}
              onRetry={() => void transactions.refetch()}
            />
          ) : null}
          <div className="mt-3 divide-y divide-border-subtle">
            {(transactions.data?.transactions ?? []).slice(0, 8).map((tx, index) => {
              const activityKey = `${tx.createdAt}:${tx.kind}:${tx.credits}:${index}`;
              return (
                <div
                  key={activityKey}
                  className="flex items-center justify-between gap-4 py-2 text-sm"
                >
                  <span className="text-muted-foreground">
                    <TransactionLabel kind={tx.kind} />
                  </span>
                  <span className="font-medium tabular-nums text-foreground">
                    {formatCreditsDelta(tx.credits)}
                  </span>
                </div>
              );
            })}
            {transactions.data && transactions.data.transactions.length === 0 ? (
              <p className={role.emptyLine}>
                <Trans>No billing activity yet.</Trans>
              </p>
            ) : null}
          </div>
        </section>
        <ByoUsageList variant="full" />
      </div>
    </main>
  );
}

function TransactionLabel({ kind }: { kind: BillingTransaction["kind"] }) {
  switch (kind) {
    case "purchase":
      return <Trans>Extra credits</Trans>;
    case "monthly":
      return <Trans>Monthly credits</Trans>;
    case "refund":
      return <Trans>Refund</Trans>;
    case "adjustment":
      return <Trans>Billing adjustment</Trans>;
  }
}

const PLAN_COPY: Record<
  BillingPlanId,
  { name: MessageDescriptor; description: MessageDescriptor }
> = {
  plan_standard: {
    name: msg`Standard`,
    description: msg`Monthly credits for steady serial drafting.`,
  },
  plan_premium: {
    name: msg`Premium`,
    description: msg`Higher monthly credits for long drafting days.`,
  },
};

function PlanCard({
  entry,
  current,
  children,
}: {
  entry: BillingPlanEntry;
  current: boolean;
  children: ReactNode;
}) {
  const { _ } = useLingui();
  const copy = PLAN_COPY[entry.id];
  const price = formatUsd(entry.priceUsd);
  const credits = formatCredits(entry.monthlyCredits);

  return (
    <article className="surface-card flex flex-col gap-4 p-4">
      <div>
        <div className="flex items-baseline justify-between gap-3">
          <p className="font-medium">{_(copy.name)}</p>
          {current ? (
            <p className={role.rowSecondary}>
              <Trans>Current plan</Trans>
            </p>
          ) : null}
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{_(copy.description)}</p>
      </div>
      <div className="mt-auto">
        <p className="text-2xl font-semibold tracking-tight">
          {entry.interval === "year" ? (
            <Trans>{price} / year</Trans>
          ) : (
            <Trans>{price} / month</Trans>
          )}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          <Trans>{credits} monthly credits</Trans>
        </p>
        {children}
      </div>
    </article>
  );
}

function SubscribeButton({
  entry,
  waiting,
  pending,
  errorMessage,
  onRetry,
  onCheckout,
}: {
  entry: BillingPlanEntry;
  waiting: boolean;
  pending: boolean;
  errorMessage: string | null;
  onRetry: () => void;
  onCheckout: (request: CreateCheckoutSessionRequest) => void;
}) {
  return (
    <>
      <Button
        type="button"
        className="mt-3 w-full"
        disabled={!entry.checkoutAvailable || waiting || pending}
        aria-busy={pending || undefined}
        onClick={() => onCheckout(baseCheckoutRequest(entry))}
      >
        {pending ? <Trans>Opening checkout…</Trans> : <Trans>Subscribe</Trans>}
      </Button>
      <p className={`mt-2 ${role.rowSecondary}`}>
        {entry.interval === "year" ? (
          <Trans>Renews yearly until you cancel.</Trans>
        ) : (
          <Trans>Renews monthly until you cancel.</Trans>
        )}
      </p>
      {errorMessage ? <InlineErrorRow message={errorMessage} onRetry={onRetry} /> : null}
    </>
  );
}

function ManagePlan({ subscription }: { subscription: BillingSubscription }) {
  const portal = useCreatePortalSession();
  const open = () => portal.mutate();

  return (
    <>
      <PlanStanding subscription={subscription} />
      <Button
        type="button"
        variant="outline"
        className="mt-3 w-full"
        disabled={portal.isPending}
        aria-busy={portal.isPending || undefined}
        onClick={open}
      >
        {portal.isPending ? <Trans>Opening Stripe…</Trans> : <Trans>Manage or cancel plan</Trans>}
      </Button>
      {portal.isError ? (
        <InlineErrorRow message={<Trans>Couldn’t open</Trans>} onRetry={open} />
      ) : null}
    </>
  );
}

function PlanStanding({ subscription }: { subscription: BillingSubscription }) {
  switch (subscription.status) {
    case "past_due":
    case "unpaid":
      return (
        <PlanProblem>
          <Trans>Payment failed. Update your card to keep this plan.</Trans>
        </PlanProblem>
      );
    case "incomplete":
      return (
        <PlanProblem>
          <Trans>First payment not completed.</Trans>
        </PlanProblem>
      );
    case "paused":
      return (
        <PlanProblem>
          <Trans>Paused. Add a card to resume this plan.</Trans>
        </PlanProblem>
      );
    case "active":
    case "trialing": {
      const date = new Intl.DateTimeFormat(i18n.locale, {
        month: "long",
        day: "numeric",
        year: "numeric",
      }).format(new Date(subscription.periodEnd));
      return (
        <p className="mt-1 text-sm text-muted-foreground">
          {subscription.ending ? <Trans>Ends on {date}</Trans> : <Trans>Renews on {date}</Trans>}
        </p>
      );
    }
  }
}

function PlanProblem({ children }: { children: ReactNode }) {
  return (
    <p className="mt-1 flex items-start gap-1.5 text-sm text-foreground">
      <AlertCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" aria-hidden />
      <span>{children}</span>
    </p>
  );
}
