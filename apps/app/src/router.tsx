import { createRouter } from "@tanstack/react-router";
import { LoadFailure } from "@/components/app/LoadFailure";
import { initBrowserSentry } from "@/core/sentry";
import { createSpaceKeyRecord } from "@/features/project/routing/space-keys";
import { parseBrowserSearch, stringifyBrowserSearch } from "./router-search";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  if (typeof window !== "undefined") {
    initBrowserSentry();
  }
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
