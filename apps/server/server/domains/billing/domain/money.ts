import { BillingRequestError } from "./errors.js";

const MILLICREDITS_PER_STRIPE_CENT = 1_000n;

export function usdToMillicredits(usd: string): bigint {
  if (!/^\d+(?:\.\d{1,2})?$/.test(usd)) {
    throw new BillingRequestError(
      "amountUsd must be a positive USD decimal with at most 2 decimal places",
    );
  }
  const [whole, fraction = ""] = usd.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  if (cents <= 0n) throw new BillingRequestError("amountUsd must be positive");
  return cents * MILLICREDITS_PER_STRIPE_CENT;
}

export function millicreditsToStripeCents(value: string | bigint): number {
  const millicredits = typeof value === "bigint" ? value : BigInt(value);
  if (millicredits <= 0n) throw new Error("grantMillicredits must be positive");
  const cents = millicredits / MILLICREDITS_PER_STRIPE_CENT;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error("grantMillicredits is too large for a Stripe unit_amount");
  }
  return Number(cents);
}
