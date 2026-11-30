import type { Database } from "@meridian/database";
import { users } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import type { StripeCustomers } from "../../service.js";
import type { StripeBillingGateway } from "../stripe/stripe-gateway.js";

export function createStripeCustomerProvisioner(input: {
  db: Database;
  stripeGateway: StripeBillingGateway | null;
}): StripeCustomers {
  const { db, stripeGateway } = input;
  const find = async (userId: string) => {
    const [existing] = await db
      .select({ stripeCustomerId: users.stripeCustomerId })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    return existing?.stripeCustomerId ?? null;
  };
  const getOrCreate = async (userId: string) => {
    const existing = await find(userId);
    if (existing) return existing;
    if (!stripeGateway) throw new Error("Stripe checkout is not configured");

    const customer = await stripeGateway.createCustomer({ userId });
    await db
      .update(users)
      .set({ stripeCustomerId: customer.id, updatedAt: new Date().toISOString() })
      .where(and(eq(users.id, userId), isNull(users.stripeCustomerId)));

    const winner = await find(userId);
    if (!winner) throw new Error("Stripe customer creation did not persist");
    return winner;
  };
  return { find, getOrCreate };
}
