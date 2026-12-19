import { isUuid } from "@meridian/contracts/request-id";
import { type AnyRouter, redirect, useRouter, useRouterState } from "@tanstack/react-router";
import { useMemo } from "react";

/**
 * The current slugs this router knows for each Space, replacing a Space's entry whenever its slug
 * changes so an old or taken-over slug always resolves through the server. Lives in router
 * context, one per router, never in a module: server rendering serves many writers from one
 * process.
 */
export type SpaceKeyRecord = { ids: Map<string, string>; slugs: Map<string, string> };

export function createSpaceKeyRecord(): SpaceKeyRecord {
  return { ids: new Map(), slugs: new Map() };
}

/** Records a Space's current slug, dropping any previous slug entry for that Space. */
export function recordSpaceKey(
  record: SpaceKeyRecord,
  space: { id: string; slug: string | null },
): void {
  if (!space.slug) return;
  const slug = space.slug.toLowerCase();
  const previousSlug = record.slugs.get(space.id);
  if (previousSlug && previousSlug !== slug && record.ids.get(previousSlug) === space.id) {
    record.ids.delete(previousSlug);
  }
  const previousHolder = record.ids.get(slug);
  if (previousHolder && previousHolder !== space.id && record.slugs.get(previousHolder) === slug) {
    record.slugs.delete(previousHolder);
  }
  record.ids.set(slug, space.id);
  record.slugs.set(space.id, slug);
}

/**
 * Prints and reads the Space segment of a `/spaces/<key>/…` URL. The Space whose URL is shown
 * prints the URL's own key, so every href compared against the address bar agrees until the
 * canonical replace changes it; any other Space prints its known slug, else its UUID.
 */
export type SpaceKeys = { keyOf(projectId: string): string; idOf(key: string): string | null };

export function urlSpaceKey(pathname: string): string | null {
  const [, screen, key] = pathname.split("/");
  if ((screen !== "spaces" && screen !== "p") || !key) return null;
  try {
    return decodeURIComponent(key);
  } catch {
    return null;
  }
}

/** `href` with its Space segment set to `key`, keeping the rest of the path, search and hash. */
export function withSpaceKey(href: string, key: string): string {
  const cut = href.search(/[?#]/);
  const parts = (cut < 0 ? href : href.slice(0, cut)).split("/");
  parts[2] = encodeURIComponent(key);
  return parts.join("/") + (cut < 0 ? "" : href.slice(cut));
}

/** Redirects `/spaces/<old>/…` or `/p/<old>/…` to `/spaces/<space>/…`, keeping encoded paths. */
export function redirectToSpaceKey(
  location: { pathname: string; search: Record<string, unknown>; hash: string },
  space: string,
) {
  // TanStack Router keeps `%23` and `%3F` encoded in `location.pathname` and encodes `_splat`
  // segments when building the target URL; decode each segment first so it isn't double-encoded.
  const rest = location.pathname
    .split("/")
    .slice(3)
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join("/");
  return redirect({
    to: "/spaces/$space/$",
    params: { space, _splat: rest },
    search: location.search,
    hash: location.hash ? location.hash.replace(/^#/, "") : undefined,
    replace: true,
  });
}

type ListedSpace = { id: string; slug: string | null };
type ActiveSpaceMatch = { key: string; projectId: string; slug: string | null };
type SpaceKeyFallback = {
  activeSpace?: ActiveSpaceMatch | null;
  listedSpaces?: ReadonlyArray<ListedSpace> | null;
};

type MatchLike = { routeId: string; params?: unknown; loaderData?: unknown };

function readActiveSpace(match: MatchLike | undefined): ActiveSpaceMatch | null {
  if (!match) return null;
  const loaderData = match.loaderData as
    | { projectId?: string | null; project?: { slug?: string | null } | null; unresolved?: boolean }
    | undefined;
  const key = (match.params as { space?: string } | undefined)?.space;
  if (!key || !loaderData || loaderData.unresolved || !loaderData.projectId) return null;
  return { key, projectId: loaderData.projectId, slug: loaderData.project?.slug ?? null };
}

function readListedSpaces(match: MatchLike | undefined): ReadonlyArray<ListedSpace> | null {
  const projects = (
    match?.loaderData as { projects?: ReadonlyArray<ListedSpace> | null } | undefined
  )?.projects;
  return Array.isArray(projects) ? projects : null;
}

function matchSpaceKeys(matches: ReadonlyArray<MatchLike>): SpaceKeyFallback {
  return {
    activeSpace: readActiveSpace(
      matches.find((m) => m.routeId === "/_authenticated/spaces/$space"),
    ),
    listedSpaces: readListedSpaces(matches.find((m) => m.routeId === "/_authenticated")),
  };
}

export function spaceKeys(
  record: SpaceKeyRecord,
  shownKey: string | null,
  fallback?: SpaceKeyFallback,
): SpaceKeys {
  const active = fallback?.activeSpace ?? null;
  const listed = fallback?.listedSpaces ?? null;
  const idOf = (key: string) => {
    const lower = key.toLowerCase();
    if (isUuid(lower)) return lower;
    if (active && (active.key.toLowerCase() === lower || active.slug === lower)) {
      return active.projectId;
    }
    const recorded = record.ids.get(lower);
    if (recorded) return recorded;
    if (listed) {
      const match = listed.find((space) => space.slug === lower);
      if (match) return match.id;
    }
    return null;
  };
  return {
    idOf,
    keyOf: (projectId) => {
      if (shownKey !== null && idOf(shownKey) === projectId) return shownKey;
      if (active && active.projectId === projectId && active.slug) return active.slug;
      const recorded = record.slugs.get(projectId);
      if (recorded) return recorded;
      if (listed) {
        const match = listed.find((space) => space.id === projectId);
        if (match?.slug) return match.slug;
      }
      return projectId;
    },
  };
}

/** The keys as the address bar stands now, for code that runs outside render. */
export function routerSpaceKeys(router: AnyRouter): SpaceKeys {
  return spaceKeys(
    router.options.context.spaceKeys,
    urlSpaceKey(router.history.location.pathname),
    matchSpaceKeys(router.state.matches),
  );
}

export function useSpaceKeyRecord(): SpaceKeyRecord {
  return useRouter().options.context.spaceKeys;
}

export function useSpaceKeys(): SpaceKeys {
  const record = useSpaceKeyRecord();
  const shownKey = useRouterState({ select: (state) => urlSpaceKey(state.location.pathname) });
  const spaceMatch = useRouterState({
    select: (state) => state.matches.find((m) => m.routeId === "/_authenticated/spaces/$space"),
  });
  const authMatch = useRouterState({
    select: (state) => state.matches.find((m) => m.routeId === "/_authenticated"),
  });
  return useMemo(
    () =>
      spaceKeys(record, shownKey, {
        activeSpace: readActiveSpace(spaceMatch),
        listedSpaces: readListedSpaces(authMatch),
      }),
    [record, shownKey, spaceMatch, authMatch],
  );
}
