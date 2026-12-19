import { createRouter } from "@tanstack/react-router";
import { LoadFailure } from "@/components/app/LoadFailure";
import { createSpaceKeyRecord } from "@/features/project/routing/space-keys";
import { parseBrowserSearch, stringifyBrowserSearch } from "./router-search";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    context: { spaceKeys: createSpaceKeyRecord() },
    parseSearch: parseBrowserSearch,
    stringifySearch: stringifyBrowserSearch,
    scrollRestoration: ({ location }) =>
      !location.pathname.startsWith("/spaces/") && !location.pathname.startsWith("/p/"),
    defaultPendingMinMs: 0,
    defaultErrorComponent: LoadFailure,
  });
}
