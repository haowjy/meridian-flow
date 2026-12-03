import { createRouter } from "@tanstack/react-router";
import { LoadFailure } from "@/components/app/LoadFailure";
import { parseBrowserSearch, stringifyBrowserSearch } from "./router-search";
import { routeTree } from "./routeTree.gen";

export function getRouter() {
  return createRouter({
    routeTree,
    parseSearch: parseBrowserSearch,
    stringifySearch: stringifyBrowserSearch,
    scrollRestoration: ({ location }) =>
      !location.pathname.startsWith("/spaces/") && !location.pathname.startsWith("/p/"),
    defaultPendingMinMs: 0,
    defaultErrorComponent: LoadFailure,
  });
}
