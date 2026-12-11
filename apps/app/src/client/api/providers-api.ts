import type {
  AiProviderId,
  ProviderAccountResponse,
  ProviderAccountView,
  ProvidersListResponse,
  PutProviderApiKeyRequest,
  PutProviderRoutingRequest,
} from "@meridian/contracts/providers";
import { deleteJson, getJson, postJson, putJson } from "./http-client";

const PROVIDERS = "/api/account/providers";
const providerPath = (provider: AiProviderId) => `${PROVIDERS}/${encodeURIComponent(provider)}`;

export async function listProviders(signal?: AbortSignal): Promise<ProviderAccountView[]> {
  return (await getJson<ProvidersListResponse>(PROVIDERS, { signal })).providers;
}

export async function saveProviderApiKey(
  provider: AiProviderId,
  body: PutProviderApiKeyRequest,
): Promise<ProviderAccountView> {
  return (await putJson<ProviderAccountResponse>(`${providerPath(provider)}/api-key`, body))
    .provider;
}

export async function checkProviderApiKey(provider: AiProviderId): Promise<ProviderAccountView> {
  return (await postJson<ProviderAccountResponse>(`${providerPath(provider)}/api-key/check`, {}))
    .provider;
}

export async function removeProviderApiKey(provider: AiProviderId): Promise<ProviderAccountView> {
  return (await deleteJson<ProviderAccountResponse>(`${providerPath(provider)}/api-key`)).provider;
}

export async function setProviderRouting(
  provider: AiProviderId,
  body: PutProviderRoutingRequest,
): Promise<ProviderAccountView> {
  return (await putJson<ProviderAccountResponse>(`${providerPath(provider)}/routing`, body))
    .provider;
}
