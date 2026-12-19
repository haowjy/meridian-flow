import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/p/$space")({
  beforeLoad: ({ params, location }) => {
    const rest = location.pathname.split("/").slice(3).join("/");
    throw redirect({
      to: "/spaces/$space/$",
      params: { space: params.space, _splat: rest },
      search: location.search,
      hash: location.hash ? location.hash.replace(/^#/, "") : undefined,
      replace: true,
    });
  },
});
