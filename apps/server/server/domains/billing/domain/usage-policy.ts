import type { CreditDebitInput, CreditLedger } from "./credit-ledger.js";
import { ensureFreeTier } from "./free-grants.js";

/** An estimated maximum cost held against a user's balance until the call's debit lands. */
export interface ModelCallReservation {
  release(): void;
}

export interface BillingUsagePolicy {
  canStartTurn(userId: string): Promise<boolean>;
  /** Whether the balance, less what in-flight calls may still cost, is not below zero. */
  canContinueModelCall(userId: string): Promise<boolean>;
  /**
   * Checks as `canContinueModelCall` does and, in the same step, holds the estimate against the
   * balance so a fan-out of concurrent calls cannot all pass the check before any debit lands.
   * Reservations live in this process only.
   */
  reserveModelCall(
    userId: string,
    estimateMillicredits: bigint,
  ): Promise<ModelCallReservation | null>;
  debit(input: CreditDebitInput): Promise<{ transactionId: string }>;
}

async function balanceAfterEntitlement(ledger: CreditLedger, userId: string): Promise<bigint> {
  await ensureFreeTier(ledger, userId);
  return BigInt(await ledger.getBalance({ userId }));
}

export function createBillingUsagePolicy(ledger: CreditLedger): BillingUsagePolicy {
  const reserved = new Map<string, bigint>();
  const heldBy = (userId: string) => reserved.get(userId) ?? 0n;
  const available = async (userId: string) =>
    (await balanceAfterEntitlement(ledger, userId)) - heldBy(userId);
  return {
    async canStartTurn(userId) {
      return (await available(userId)) > 0n;
    },
    async canContinueModelCall(userId) {
      return (await available(userId)) >= 0n;
    },
    async reserveModelCall(userId, estimateMillicredits) {
      const balance = await balanceAfterEntitlement(ledger, userId);
      // No await from here to the set: the check and the hold are one step.
      if (balance - heldBy(userId) < 0n) return null;
      reserved.set(userId, heldBy(userId) + estimateMillicredits);
      let held = true;
      return {
        release() {
          if (!held) return;
          held = false;
          const left = heldBy(userId) - estimateMillicredits;
          if (left > 0n) reserved.set(userId, left);
          else reserved.delete(userId);
        },
      };
    },
    async debit(input) {
      await ensureFreeTier(ledger, input.userId);
      return ledger.debit(input);
    },
  };
}
