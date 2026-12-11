import { assertOutsideTransaction } from "../../../shared/drizzle-transaction.js";
import type { ModelUsageOwner, ThreadUsageOwner } from "../../../shared/usage-owner.js";
import { WEB_SEARCH_MILLICREDITS } from "./billing-config.js";
import type { CreditLedger } from "./credit-ledger.js";
import { ensureFreeTier } from "./free-grants.js";

// A subscription lot expires at the period end, but Stripe charges the renewal and sends the next
// lot about an hour later; without this a renewing subscriber's own key stops for that hour.
const SUBSCRIPTION_RENEWAL_GRACE_MS = 24 * 60 * 60 * 1000;

export interface BillingUsagePolicy {
  reserveWebSearch(
    owner: ThreadUsageOwner & { usageEventId: string },
    signal: AbortSignal,
  ): Promise<((succeeded: boolean) => Promise<void>) | null>;
  canStartTurn(userId: string): Promise<boolean>;
  isSubscribed(userId: string): Promise<boolean>;
  debit(owner: ModelUsageOwner & { usageEventId: string }, millicredits: string): Promise<void>;
  reserve(
    owner: ModelUsageOwner & { usageEventId: string },
    estimate: bigint,
    signal?: AbortSignal,
  ): Promise<((millicredits: string) => Promise<void>) | null>;
}

async function balanceAfterEntitlement(ledger: CreditLedger, userId: string): Promise<bigint> {
  await ensureFreeTier(ledger, userId);
  return BigInt(await ledger.getBalance({ userId }));
}

interface AccountHolds {
  held: bigint;
  references: number;
  tail: Promise<unknown>;
  waiters: Set<() => void>;
}

function underLock<T>(state: AccountHolds, body: () => T | Promise<T>): Promise<T> {
  const work = state.tail.then(body);
  state.tail = work.catch(() => undefined);
  return work;
}

function waitForRelease(state: AccountHolds, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const wake = () => {
      state.waiters.delete(wake);
      signal?.removeEventListener("abort", wake);
      resolve();
    };
    state.waiters.add(wake);
    signal?.addEventListener("abort", wake, { once: true });
  });
}

export function createBillingUsagePolicy(ledger: CreditLedger): BillingUsagePolicy {
  const accounts = new Map<string, AccountHolds>();
  const policy: BillingUsagePolicy = {
    async reserveWebSearch(owner, signal) {
      const settle = await policy.reserve(owner, BigInt(WEB_SEARCH_MILLICREDITS), signal);
      return settle && ((succeeded) => settle(succeeded ? WEB_SEARCH_MILLICREDITS : "0"));
    },
    async canStartTurn(userId) {
      return (await balanceAfterEntitlement(ledger, userId)) > 0n;
    },
    async isSubscribed(userId) {
      return ledger.hasUnexpiredLot({
        userId,
        source: "subscription",
        graceMs: SUBSCRIPTION_RENEWAL_GRACE_MS,
      });
    },
    async debit(owner, millicredits) {
      assertOutsideTransaction("model call debit");
      if (BigInt(millicredits) > 0n) await ledger.debit({ ...owner, millicredits });
    },
    async reserve(owner, estimate, signal) {
      assertOutsideTransaction("model call reservation");
      const { userId } = owner;
      const state = accounts.get(userId) ?? {
        held: 0n,
        references: 0,
        tail: Promise.resolve(),
        waiters: new Set<() => void>(),
      };
      accounts.set(userId, state);
      state.references++;
      const dropReference = () => {
        if (--state.references === 0) accounts.delete(userId);
      };
      try {
        for (;;) {
          const admission = await underLock(state, async () => {
            signal?.throwIfAborted();
            const balance = await balanceAfterEntitlement(ledger, userId);
            signal?.throwIfAborted();
            if (balance <= 0n) return { kind: "spent" } as const;
            if (balance < state.held) {
              return { kind: "wait", released: waitForRelease(state, signal) } as const;
            }
            state.held += estimate;
            state.references++;
            return { kind: "held" } as const;
          });
          if (admission.kind === "spent") return null;
          if (admission.kind === "wait") {
            await admission.released;
            signal?.throwIfAborted();
            continue;
          }
          return async (millicredits) => {
            try {
              assertOutsideTransaction("model call settlement");
              if (BigInt(millicredits) > 0n) await ledger.debit({ ...owner, millicredits });
            } finally {
              // A balance read started before commit must still see this hold.
              await underLock(state, () => {
                state.held -= estimate;
                for (const wake of state.waiters) wake();
                dropReference();
              });
            }
          };
        }
      } finally {
        dropReference();
      }
    },
  };
  return policy;
}
