import type { ConnectedAppId, ConnectedAppView } from "@meridian/contracts/mcp";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAccountEpochSignal, useAccountId } from "@/client/account/account-context";
import { disconnectConnectedApp, listConnectedApps } from "@/client/api/connected-apps-api";

export const connectedAppsKey = (accountId: string) =>
  ["account", accountId, "connected-apps"] as const;

export function useConnectedApps() {
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  return useQuery({
    queryKey: connectedAppsKey(accountId),
    queryFn: ({ signal }) => listConnectedApps(AbortSignal.any([accountSignal, signal])),
    staleTime: 30_000,
  });
}

export function useDisconnectConnectedApp() {
  const accountId = useAccountId();
  const queryClient = useQueryClient();
  const key = connectedAppsKey(accountId);

  return useMutation({
    mutationFn: (id: ConnectedAppId) => disconnectConnectedApp(id),
    onMutate: async (id) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ConnectedAppView[]>(key);
      queryClient.setQueryData<ConnectedAppView[]>(key, (current) =>
        current ? current.filter((app) => app.id !== id) : current,
      );
      return { previous };
    },
    onError: (_error, _id, context) => {
      if (context?.previous) {
        queryClient.setQueryData(key, context.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: key });
    },
  });
}
