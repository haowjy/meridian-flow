import type { BillingByoUsageEntry } from "@meridian/contracts/protocol";

export interface ByoUsageReader {
  listByoUsage(input: { userId: string; limit?: number }): Promise<BillingByoUsageEntry[]>;
}
