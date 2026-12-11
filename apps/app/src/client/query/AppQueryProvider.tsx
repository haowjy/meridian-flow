import type { ProjectListItem } from "@meridian/contracts/projects";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";

export const HINT_BACKED_QUERY = {
  staleTime: Number.POSITIVE_INFINITY,
  refetchOnReconnect: "always" as const,
};

export type AppQueryProviderProps = {
  initialProjects: ProjectListItem[] | null;
  children: ReactNode;
};

export function AppQueryProvider({ initialProjects, children }: AppQueryProviderProps) {
  const [queryClient] = useState(() => {
    const client = new QueryClient({
      defaultOptions: {
        queries: {
          retry: 1,
          staleTime: 30_000,
          enabled: projectReadEnabled(),
        },
      },
    });
    if (initialProjects !== null) {
      client.setQueryData(projectQueryKeys.list, initialProjects);
    }
    return client;
  });

  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}
