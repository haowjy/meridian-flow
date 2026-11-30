import type {
  BillingCatalogEntry,
  BillingExtraUsageEntry,
  BillingPlanEntry,
} from "@meridian/contracts/protocol";
import { EXTRA_USAGE_CONFIG, FREE_GRANT, PLANS } from "./billing-config.js";

export interface BillingPlanCatalogEntry extends Omit<BillingPlanEntry, "checkoutAvailable"> {
  grantMillicredits: string;
  interval: "month" | "year";
  stripePriceEnv: string;
  offered: boolean;
}

export interface ExtraUsageConfig extends Omit<BillingExtraUsageEntry, "checkoutAvailable"> {
  stripeProductName: string;
}

export type BillingCatalogServerEntry = BillingPlanCatalogEntry | ExtraUsageConfig;

export interface BillingPlanPriceBinding {
  entryId: string;
  stripePriceId: string;
  grantMillicredits: string;
}

export const FREE_TIER = { ...FREE_GRANT, kind: "plan" as const } satisfies BillingPlanCatalogEntry;

const allPlans: BillingPlanCatalogEntry[] = PLANS.map((plan) => ({ ...plan, kind: "plan" }));

/** The plans writers can list and buy: rows with `offered: false` are retired. */
export const BILLING_PLANS = allPlans.filter((plan) => plan.offered);

export const EXTRA_USAGE = {
  ...EXTRA_USAGE_CONFIG,
  kind: "extra-usage" as const,
} satisfies ExtraUsageConfig;

export const BILLING_CATALOG = {
  entries: [...BILLING_PLANS, EXTRA_USAGE],
};

export function catalogEntry(id: string): BillingCatalogServerEntry | null {
  return BILLING_CATALOG.entries.find((entry) => entry.id === id) ?? null;
}

export function billingPlanPriceBindings(
  env: NodeJS.ProcessEnv,
  options: { requireRetired: boolean },
): BillingPlanPriceBinding[] {
  const bindings = allPlans.flatMap((entry) => {
    const stripePriceId = env[entry.stripePriceEnv];
    if (!stripePriceId) {
      if (options.requireRetired && !entry.offered) {
        throw new Error(
          `${entry.stripePriceEnv} is unset, but retired plan ${entry.id} can still be invoiced; set it`,
        );
      }
      return [];
    }
    return [{ entryId: entry.id, stripePriceId, grantMillicredits: entry.grantMillicredits }];
  });
  const byPrice = new Map<string, string>();
  for (const binding of bindings) {
    const other = byPrice.get(binding.stripePriceId);
    if (other) {
      throw new Error(
        `Plans ${other} and ${binding.entryId} are bound to the same Stripe Price ${binding.stripePriceId}`,
      );
    }
    byPrice.set(binding.stripePriceId, binding.entryId);
  }
  return bindings;
}

export function publicCatalogEntry(
  entry: BillingCatalogServerEntry,
  input: { checkoutAvailable: boolean },
): BillingCatalogEntry {
  if (entry.kind === "plan") {
    return {
      id: entry.id,
      kind: "plan",
      name: entry.name,
      checkoutAvailable: input.checkoutAvailable,
      description: entry.description,
      priceUsd: entry.priceUsd,
      interval: entry.interval,
    };
  }
  return {
    id: entry.id,
    kind: "extra-usage",
    name: entry.name,
    checkoutAvailable: input.checkoutAvailable,
    description: entry.description,
    amountOptions: {
      minUsd: entry.amountOptions.minUsd,
      maxUsd: entry.amountOptions.maxUsd,
      defaultUsd: entry.amountOptions.defaultUsd,
      presetsUsd: [...entry.amountOptions.presetsUsd],
    },
  };
}
