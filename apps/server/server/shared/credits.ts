export const MILLICREDITS_PER_CREDIT = 1_000n;

/** A signed amount to the millicredit (up to three decimals), for a row that must never read as zero. */
export function exactCredits(value: string): number {
  return Number(value) / Number(MILLICREDITS_PER_CREDIT);
}
