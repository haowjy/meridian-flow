import { createFileRoute, redirect } from "@tanstack/react-router";
import { awaitActiveOnboardingCompletion } from "@/client/query/project-commands";
import { ProjectLibrary } from "@/features/home/ProjectLibrary";

export const Route = createFileRoute("/_authenticated/")({
  loader: async ({ parentMatchPromise }) => {
    const { user } = (await parentMatchPromise).loaderData ?? {};
    if (
      user &&
      user.onboardedAt === null &&
      !(await awaitActiveOnboardingCompletion(user.userId))
    ) {
      throw redirect({ to: "/welcome", replace: true });
    }
  },
  component: ProjectLibrary,
});
