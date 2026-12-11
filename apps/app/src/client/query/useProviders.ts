import type {
  AiProviderId,
  ProviderAccountView,
  ProviderRoute,
} from "@meridian/contracts/providers";
import { type QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccountEpochSignal, useAccountId } from "@/client/account/account-context";
import {
  checkProviderApiKey,
  listProviders,
  removeProviderApiKey,
  restoreProviderApiKey,
  saveProviderApiKey,
  setProviderRouting,
} from "@/client/api/providers-api";
import { agentCatalogQueryKey } from "./useAgentCatalog";

export const providersQueryKey = (accountId: string) =>
  ["account", accountId, "providers"] as const;

function upsertProvider(
  queryClient: QueryClient,
  accountId: string,
  next: ProviderAccountView,
): void {
  queryClient.setQueryData<ProviderAccountView[]>(providersQueryKey(accountId), (current) => {
    if (!current) return [next];
    const index = current.findIndex((item) => item.provider === next.provider);
    if (index === -1) return [...current, next];
    return current.map((item) => (item.provider === next.provider ? next : item));
  });
}

export function invalidateProviderDependents(queryClient: QueryClient, accountId: string): void {
  void queryClient.invalidateQueries({ queryKey: ["models", accountId] });
  void queryClient.invalidateQueries({ queryKey: agentCatalogQueryKey(accountId) });
  void queryClient.invalidateQueries({
    predicate: (query) =>
      (query.queryKey[0] === "threads" && query.queryKey[2] === "swap-preview") ||
      (query.queryKey[0] === "projects" &&
        query.queryKey[2] === "agent-catalog" &&
        query.queryKey[3] === accountId),
  });
}

export function useProviders() {
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  return useQuery({
    queryKey: providersQueryKey(accountId),
    queryFn: ({ signal }) => listProviders(AbortSignal.any([accountSignal, signal])),
    staleTime: 60_000,
    refetchOnMount: "always",
    refetchInterval: (query) =>
      query.state.data?.some((item) => item.apiKey?.status === "unchecked") ? 1_000 : false,
  });
}

export function useAnthropicProvider() {
  const query = useProviders();
  const account = query.data?.find((item) => item.provider === "anthropic") ?? null;
  const isApiKeyActive = account?.route === "api_key" && account.apiKey !== null;
  return { ...query, account, isApiKeyActive };
}

function useProviderMutation<TVariables>(
  mutationFn: (variables: TVariables) => Promise<ProviderAccountView>,
) {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  return useMutation({
    mutationFn,
    onSuccess: (next) => {
      upsertProvider(queryClient, accountId, next);
      invalidateProviderDependents(queryClient, accountId);
    },
  });
}

export function useSaveProviderApiKey(provider: AiProviderId = "anthropic") {
  return useProviderMutation((apiKey: string) => saveProviderApiKey(provider, { apiKey }));
}

export function useCheckProviderApiKey(provider: AiProviderId = "anthropic") {
  return useProviderMutation<void>(() => checkProviderApiKey(provider));
}

export function useRemoveProviderApiKey(provider: AiProviderId = "anthropic") {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  return useMutation({
    mutationFn: () => removeProviderApiKey(provider),
    onSuccess: (result) => {
      upsertProvider(queryClient, accountId, result.provider);
      invalidateProviderDependents(queryClient, accountId);
    },
  });
}

export function useRestoreProviderApiKey(provider: AiProviderId = "anthropic") {
  return useProviderMutation((undoToken: string) => restoreProviderApiKey(provider, { undoToken }));
}

export function useSetProviderRouting(provider: AiProviderId = "anthropic") {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  return useMutation({
    mutationFn: (route: ProviderRoute) => setProviderRouting(provider, { route }),
    onMutate: async (route) => {
      await queryClient.cancelQueries({ queryKey: providersQueryKey(accountId) });
      const previous = queryClient.getQueryData<ProviderAccountView[]>(
        providersQueryKey(accountId),
      );
      queryClient.setQueryData<ProviderAccountView[]>(providersQueryKey(accountId), (current) =>
        current?.map((item) => (item.provider === provider ? { ...item, route } : item)),
      );
      return { previous };
    },
    onError: (_error, _route, context) => {
      if (context?.previous) {
        queryClient.setQueryData(providersQueryKey(accountId), context.previous);
      }
    },
    onSuccess: (next) => {
      upsertProvider(queryClient, accountId, next);
    },
    onSettled: () => {
      invalidateProviderDependents(queryClient, accountId);
    },
  });
}
