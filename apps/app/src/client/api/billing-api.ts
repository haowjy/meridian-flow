import type {
  BillingBalanceResponse,
  BillingProductsResponse,
  BillingSubscriptionResponse,
  BillingTransactionsResponse,
  CreateCheckoutSessionRequest,
  CreateCheckoutSessionResponse,
  CreatePortalSessionRequest,
  CreatePortalSessionResponse,
} from "@meridian/contracts/protocol";
import {
  apiBillingBalancePath,
  apiBillingCheckoutSessionsPath,
  apiBillingPortalSessionsPath,
  apiBillingProductsPath,
  apiBillingSubscriptionPath,
  apiBillingTransactionsPath,
} from "@meridian/contracts/protocol";
import { getJson, postJson } from "./http-client";

export function getBillingBalance(): Promise<BillingBalanceResponse> {
  return getJson(apiBillingBalancePath());
}

export function getBillingTransactions(): Promise<BillingTransactionsResponse> {
  return getJson(apiBillingTransactionsPath());
}

export function getBillingProducts(): Promise<BillingProductsResponse> {
  return getJson(apiBillingProductsPath());
}

export function createCheckoutSession(
  body: CreateCheckoutSessionRequest,
): Promise<CreateCheckoutSessionResponse> {
  return postJson(apiBillingCheckoutSessionsPath(), body);
}

export function getBillingSubscription(): Promise<BillingSubscriptionResponse> {
  return getJson(apiBillingSubscriptionPath());
}

export function createPortalSession(
  body: CreatePortalSessionRequest,
): Promise<CreatePortalSessionResponse> {
  return postJson(apiBillingPortalSessionsPath(), body);
}
