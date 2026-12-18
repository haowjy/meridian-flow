import { BILLING_PLAN_IDS } from "@meridian/contracts/protocol";
import { z } from "zod";
import configJson from "./billing-config.json" with { type: "json" };
import { assertPositiveMillicredits } from "./credit-ledger.js";
import { usdToMillicredits } from "./money.js";

const usd = z.string().regex(/^\d+\.\d{2}$/, "a USD amount with two decimals");
const millicredits = z.string().regex(/^\d+$/, "an integer millicredit string");

const grant = z.strictObject({
  id: z.string().min(1),
  priceUsd: usd,
  grantMillicredits: millicredits,
  interval: z.enum(["month", "year"]),
  offered: z.boolean().default(true),
});

const plan = grant.extend({
  id: z.enum(BILLING_PLAN_IDS),
  stripePriceEnv: z.string().min(1),
});

const extraUsage = z.strictObject({
  id: z.string().min(1),
  stripeProductName: z.string().min(1),
  amountOptions: z.strictObject({
    minUsd: usd,
    maxUsd: usd,
    defaultUsd: usd,
    presetsUsd: z.array(usd).min(1),
  }),
});

const config = z
  .strictObject({
    webSearchMillicredits: millicredits,
    margin: z.string().regex(/^\d+(?:\.\d+)?$/, "a decimal"),
    freeGrant: grant,
    plans: z.array(plan).min(1),
    extraUsage,
  })
  .superRefine((value, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: "custom", message });
    const rows = [value.freeGrant, ...value.plans];
    const ids = [...rows.map((row) => row.id), value.extraUsage.id];
    if (new Set(ids).size !== ids.length) issue("entry ids must be unique");
    const envs = value.plans.map((row) => row.stripePriceEnv);
    if (new Set(envs).size !== envs.length) issue("Stripe price env names must be unique");
    if (!/[1-9]/.test(value.margin)) issue("margin must be positive");
    for (const [id, amount] of [
      ["webSearchMillicredits", value.webSearchMillicredits] as const,
      ...rows.map((row) => [row.id, row.grantMillicredits] as const),
    ]) {
      try {
        assertPositiveMillicredits(amount);
      } catch (error) {
        issue(`${id}: ${(error as Error).message}`);
      }
    }
    const { minUsd, maxUsd, defaultUsd, presetsUsd } = value.extraUsage.amountOptions;
    try {
      const [min, max, def] = [minUsd, maxUsd, defaultUsd].map(usdToMillicredits);
      if (!(min <= def && def <= max)) issue("extra usage needs min <= default <= max");
      for (const preset of presetsUsd) {
        const amount = usdToMillicredits(preset);
        if (amount < min || amount > max)
          issue(`extra usage preset ${preset} is outside min and max`);
      }
    } catch (error) {
      issue(`extra usage amounts: ${(error as Error).message}`);
    }
  });

const parsed = config.parse(configJson);

export const WEB_SEARCH_MILLICREDITS = parsed.webSearchMillicredits;
export const FREE_GRANT = parsed.freeGrant;
export const PLANS = parsed.plans;
export const EXTRA_USAGE_CONFIG = parsed.extraUsage;

/** The charge multiplier as an exact fraction, so costing rounds with integers: `1.15` is 115/100. */
export const BILLING_MARGIN = (() => {
  const [whole, fraction = ""] = parsed.margin.split(".");
  return { numerator: BigInt(whole + fraction), denominator: 10n ** BigInt(fraction.length) };
})();
