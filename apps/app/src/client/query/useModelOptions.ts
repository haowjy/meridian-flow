import { modelListSchema } from "@meridian/contracts/protocol";
import { queryOptions, useQuery } from "@tanstack/react-query";
import { useAccountEpochSignal, useAccountId } from "@/client/account/account-context";
import { getJson } from "@/client/api/http-client";

export function useModelOptions(enabled = true) {
  const accountId = useAccountId();
  const accountSignal = useAccountEpochSignal();
  return useQuery({
    ...queryOptions({
      queryKey: ["models", accountId] as const,
      queryFn: async ({ signal }) =>
        await getJson("/api/models", {
          signal: AbortSignal.any([accountSignal, signal]),
          schema: modelListSchema,
        }),
      staleTime: 10 * 60_000,
    }),
    enabled,
  });
}
