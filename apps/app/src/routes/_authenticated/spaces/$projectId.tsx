import { Trans } from "@lingui/react/macro";
import {
  createFileRoute,
  type ErrorComponentProps,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { httpErrorStatus } from "@/client/api/http-client";
import { awaitPendingProjectCreation } from "@/client/query/project-commands";
import { loadProjectEntry } from "@/client/query/project-route-data";
import {
  useProjectCreationState,
  useSettleConfirmedCreation,
} from "@/client/query/useProjectCreation";
import { useProject } from "@/client/query/useProjectList";
import { LoadFailure } from "@/components/app/LoadFailure";
import { MeridianMark } from "@/components/app/MeridianMark";
import { ProjectCreationNotice } from "@/features/project/ProjectCreationNotice";
import { ProjectRouteBootstrap } from "@/features/project/routing/ProjectRouteBootstrap";
import { PERSISTENT_SHELL_OPTIONS } from "@/router-shell";
import { Route as AuthenticatedRoute } from "../../_authenticated";

export const Route = createFileRoute("/_authenticated/spaces/$projectId")({
  ...PERSISTENT_SHELL_OPTIONS,
  loader: async ({ params, parentMatchPromise }) => {
    const { projectId } = params;
    const { user } = (await parentMatchPromise).loaderData ?? {};
    if (user && (await awaitPendingProjectCreation(user.userId, projectId)))
      return { projectId, project: null, data: null, unresolved: false };
    try {
      return { projectId, ...(await loadProjectEntry(projectId)), unresolved: false };
    } catch (cause) {
      if (typeof window !== "undefined" || httpErrorStatus(cause) !== 404) throw cause;
      return { projectId, project: null, data: null, unresolved: true };
    }
  },
  pendingMs: 0,
  pendingMinMs: 0,
  pendingComponent: PendingProject,
  errorComponent: ProjectLoadError,
  component: ProjectRoute,
});

function PendingProject() {
  return (
    <main
      className="grid h-full place-items-center bg-background text-muted-foreground"
      role="status"
    >
      <div className="flex flex-col items-center gap-3 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200">
        <MeridianMark className="size-11" animated />
        <span className="text-xs tracking-wide">
          <Trans>Loading space…</Trans>
        </span>
      </div>
    </main>
  );
}

function ProjectLoadError({ error }: ErrorComponentProps) {
  return <LoadFailure title={<Trans>Couldn’t open this space</Trans>} error={error} />;
}

function ProjectRoute() {
  const loaderData = Route.useLoaderData();
  const { projectId } = Route.useParams();
  const { user } = AuthenticatedRoute.useLoaderData();
  const creation = useProjectCreationState(projectId);
  useSettleConfirmedCreation(projectId, loaderData.data !== null, user.onboardedAt !== null);
  const router = useRouter();
  const unresolved = loaderData.unresolved;
  useEffect(() => {
    if (unresolved) void router.invalidate({ filter: (match) => match.routeId === Route.id });
  }, [unresolved, router]);
  const project = useProject(projectId, loaderData.project ?? creation.project);
  if (!project || (!loaderData.data && creation.status === "none")) return <PendingProject />;

  return (
    <ProjectIdentityBoundary projectId={projectId}>
      <div className="flex h-full min-h-0 flex-col">
        <ProjectCreationNotice creation={creation} />
        <div className="min-h-0 flex-1">
          <ProjectRouteBootstrap
            key={project.id}
            project={project}
            data={loaderData.data}
            user={user}
            pending={<PendingProject />}
          />
        </div>
      </div>
    </ProjectIdentityBoundary>
  );
}

export function ProjectIdentityBoundary({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const requestedProjectId = useRouterState({
    select: (state) => {
      try {
        return decodeURIComponent(state.location.pathname.split("/")[2] ?? "").toLowerCase();
      } catch {
        return null;
      }
    },
  });
  if (requestedProjectId !== projectId.toLowerCase()) return <PendingProject />;
  return children;
}
