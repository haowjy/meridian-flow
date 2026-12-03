const MILLICREDITS_PER_USD = 100_000n;
const MILLICREDITS_PER_CREDIT = 1_000n;
export const CREDITS_PER_USD = Number(MILLICREDITS_PER_USD / MILLICREDITS_PER_CREDIT);

/** Whole credits, rounded toward zero so a balance never reads higher than it is. */
export function millicreditsToCredits(value: string | bigint): number {
  const raw = typeof value === "bigint" ? value : BigInt(value);
  return Number(raw / MILLICREDITS_PER_CREDIT);
}

/** A signed amount to the millicredit (up to three decimals), for a row that must never read as zero. */
export function exactCredits(value: string): number {
  return Number(value) / Number(MILLICREDITS_PER_CREDIT);
}
