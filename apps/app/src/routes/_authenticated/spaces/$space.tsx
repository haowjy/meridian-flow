import { Trans } from "@lingui/react/macro";
import {
  createFileRoute,
  type ErrorComponentProps,
  isRedirect,
  redirect,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { httpErrorStatus } from "@/client/api/http-client";
import { getProject } from "@/client/api/projects-api";
import { ssrApiRequestInit } from "@/client/api/ssr-api-request";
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
import {
  recordSpaceKey,
  spaceKeys,
  urlSpaceKey,
  useSpaceKeyRecord,
  useSpaceKeys,
  withSpaceKey,
} from "@/features/project/routing/space-keys";
import { PERSISTENT_SHELL_OPTIONS } from "@/router-shell";
import { Route as AuthenticatedRoute } from "../../_authenticated";

export const Route = createFileRoute("/_authenticated/spaces/$space")({
  ...PERSISTENT_SHELL_OPTIONS,
  loader: async ({ params, parentMatchPromise, context, location }) => {
    const key = params.space;
    const record = context.spaceKeys;
    const { user } = (await parentMatchPromise).loaderData ?? {};
    let projectId = spaceKeys(record, null).idOf(key);
    try {
      if (!projectId) {
        const project = await getProject(key, ssrApiRequestInit());
        recordSpaceKey(record, project);
        projectId = project.id;
      }
      recordSpaceKey(record, { id: projectId, slug: null }, key);
      const current = record.slugs.get(projectId);
      if (current && current !== key) throw redirectToKey(location, current);
      if (user && (await awaitPendingProjectCreation(user.userId, projectId)))
        return { projectId, project: null, data: null, unresolved: false };
      const entry = await loadProjectEntry(projectId);
      recordSpaceKey(record, entry.project);
      return { projectId, ...entry, unresolved: false };
    } catch (cause) {
      if (isRedirect(cause)) throw cause;
      if (typeof window !== "undefined" || httpErrorStatus(cause) !== 404) throw cause;
      return { projectId: projectId ?? key, project: null, data: null, unresolved: true };
    }
  },
  pendingMs: 0,
  pendingMinMs: 0,
  pendingComponent: PendingProject,
  errorComponent: ProjectLoadError,
  component: ProjectRoute,
});

/** The same place under the Space's current slug, replacing the entry. */
function redirectToKey(
  location: { pathname: string; search: Record<string, unknown>; hash: string },
  space: string,
) {
  return redirect({
    to: "/spaces/$space/$",
    params: { space, _splat: location.pathname.split("/").slice(3).join("/") },
    search: location.search,
    hash: location.hash ? location.hash.replace(/^#/, "") : undefined,
    replace: true,
  });
}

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
  const { projectId } = loaderData;
  const { user } = AuthenticatedRoute.useLoaderData();
  const record = useSpaceKeyRecord();
  // A router hydrated from server rendering never ran this loader: learn the key it resolved.
  recordSpaceKey(record, { id: projectId, slug: null }, Route.useParams().space);
  const creation = useProjectCreationState(projectId);
  useSettleConfirmedCreation(projectId, loaderData.data !== null);
  const router = useRouter();
  const unresolved = loaderData.unresolved;
  useEffect(() => {
    if (unresolved) void router.invalidate({ filter: (match) => match.routeId === Route.id });
  }, [unresolved, router]);
  const project = useProject(projectId, loaderData.project ?? creation.project);
  useCanonicalSpaceKey(projectId, project?.slug ?? null);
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

/**
 * Keeps the address bar on the Space's current slug: after its create answers, after a rename
 * from anywhere, and on an entry the loader resolved from a stale list. A replace, so Back never
 * lands on the old key; the loader reruns for the new key and the workspace stays mounted.
 */
function useCanonicalSpaceKey(projectId: string, slug: string | null) {
  const router = useRouter();
  const record = useSpaceKeyRecord();
  const shownKey = useRouterState({ select: (state) => urlSpaceKey(state.location.pathname) });
  useEffect(() => {
    if (!slug || shownKey === null || shownKey === slug) return;
    if (spaceKeys(record, null).idOf(shownKey) !== projectId) return;
    recordSpaceKey(record, { id: projectId, slug });
    const location = router.history.location;
    void router.navigate({
      href: withSpaceKey(location.href, slug),
      state: { ...location.state },
      replace: true,
      resetScroll: false,
      ignoreBlocker: true,
    });
  }, [projectId, slug, shownKey, record, router]);
}

function ProjectIdentityBoundary({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  const keys = useSpaceKeys();
  const shownKey = useRouterState({ select: (state) => urlSpaceKey(state.location.pathname) });
  if (shownKey === null || keys.idOf(shownKey) !== projectId) return <PendingProject />;
  return children;
}
