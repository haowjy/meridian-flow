import { createFileRoute, redirect } from "@tanstack/react-router";
import { isOptimisticallyOnboarded } from "@/client/account/onboarding-state";
import { ProjectLibrary } from "@/features/home/ProjectLibrary";

export const Route = createFileRoute("/_authenticated/")({
  loader: async ({ parentMatchPromise }) => {
    const { user } = (await parentMatchPromise).loaderData ?? {};
    if (user && user.onboardedAt === null && !isOptimisticallyOnboarded(user.userId)) {
      throw redirect({ to: "/welcome", replace: true });
    }
  },
  component: ProjectLibrary,
});
