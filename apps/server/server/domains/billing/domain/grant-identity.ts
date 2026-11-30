import type { CreditGrantInput, CreditGrantSource, CreditLotView } from "./credit-ledger.js";

export type GrantLotSource = Extract<
  CreditLotView["source"],
  "grant" | "purchase" | "subscription"
>;

export interface GrantIdentity {
  sourceType: GrantLotSource;
  grantReason: string | null;
  stripeGrantId: string | null;
}

export function lotSourceForGrant(source: CreditGrantSource): GrantLotSource {
  if (source === "stripe") return "purchase";
  if (source === "subscription") return "subscription";
  return "grant";
}

export function grantIdentity(input: CreditGrantInput): GrantIdentity {
  const sourceType = lotSourceForGrant(input.source);
  return {
    sourceType,
    grantReason: sourceType === "purchase" ? null : (input.reason ?? null),
    stripeGrantId: input.stripeGrantId ?? null,
  };
}

export function isFreeTierGrantReason(reason: string | null): boolean {
  return reason?.startsWith("free_tier_") ?? false;
}
