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
  saveProviderApiKey,
  setProviderRouting,
} from "@/client/api/providers-api";
import { agentCatalogQueryKey } from "./useAgentCatalog";

export const providersQueryKey = (accountId: string) =>
  ["account", accountId, "providers"] as const;

export type ModelPayerKind = "direct" | "openrouter" | "flow";

const DIRECT_MAKER_PROVIDERS = new Set<string>(["anthropic", "openai", "google"]);

export function payerKindForModel(
  maker: string | null | undefined,
  activeProviders: ReadonlySet<AiProviderId>,
): ModelPayerKind {
  if (maker && DIRECT_MAKER_PROVIDERS.has(maker) && activeProviders.has(maker as AiProviderId)) {
    return "direct";
  }
  if (maker && activeProviders.has("openrouter")) {
    return "openrouter";
  }
  return "flow";
}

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

export function useActiveByoProviders() {
  const query = useProviders();
  const accounts = query.data ?? [];
  const activeProviders = new Set<AiProviderId>(
    accounts
      .filter((item) => item.route === "api_key" && item.apiKey !== null)
      .map((item) => item.provider),
  );
  const hasAnyKey = accounts.some((item) => item.apiKey !== null);
  return {
    ...query,
    accounts,
    activeProviders,
    hasAnyKey,
    payerForModel: (maker: string | null | undefined) => payerKindForModel(maker, activeProviders),
  };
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

export function useSaveProviderApiKey(provider: AiProviderId) {
  return useProviderMutation((apiKey: string) => saveProviderApiKey(provider, { apiKey }));
}

export function useCheckProviderApiKey(provider: AiProviderId) {
  return useProviderMutation<void>(() => checkProviderApiKey(provider));
}

export function useRemoveProviderApiKey(provider: AiProviderId) {
  return useProviderMutation<void>(() => removeProviderApiKey(provider));
}

export function useSetProviderRouting() {
  const queryClient = useQueryClient();
  const accountId = useAccountId();
  return useMutation({
    mutationFn: ({ provider, route }: { provider: AiProviderId; route: ProviderRoute }) =>
      setProviderRouting(provider, { route }),
    onMutate: async ({ provider, route }) => {
      await queryClient.cancelQueries({ queryKey: providersQueryKey(accountId) });
      const previous = queryClient.getQueryData<ProviderAccountView[]>(
        providersQueryKey(accountId),
      );
      queryClient.setQueryData<ProviderAccountView[]>(providersQueryKey(accountId), (current) =>
        current?.map((item) => (item.provider === provider ? { ...item, route } : item)),
      );
      return { previous };
    },
    onError: (_error, _variables, context) => {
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
