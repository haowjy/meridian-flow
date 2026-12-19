import { createFileRoute } from "@tanstack/react-router";
import { redirectToSpaceKey } from "@/features/project/routing/space-keys";

export const Route = createFileRoute("/_authenticated/p/$space")({
  beforeLoad: ({ params, location }) => {
    throw redirectToSpaceKey(location, params.space);
  },
});
