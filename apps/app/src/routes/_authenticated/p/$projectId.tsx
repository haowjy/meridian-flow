import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/p/$projectId")({
  beforeLoad: ({ params, location }) => {
    const rest = location.pathname.split("/").slice(3).join("/");
    throw redirect({
      to: "/spaces/$projectId/$",
      params: { projectId: params.projectId, _splat: rest },
      search: location.search,
      hash: location.hash ? location.hash.replace(/^#/, "") : undefined,
      replace: true,
    });
  },
});
