import { type AnyRouter, useRouter, useRouterState } from "@tanstack/react-router";
import { useMemo } from "react";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The keys this router has seen name each Space: every slug a Space was ever issued keeps naming
 * it, so an entry never goes wrong, only stale. Lives in router context, one per router, never in
 * a module: server rendering serves many writers from one process.
 */
export type SpaceKeyRecord = { ids: Map<string, string>; slugs: Map<string, string> };

export function createSpaceKeyRecord(): SpaceKeyRecord {
  return { ids: new Map(), slugs: new Map() };
}

/** Records that `key` names the Space, and the Space's current slug when it has one. */
export function recordSpaceKey(
  record: SpaceKeyRecord,
  space: { id: string; slug: string | null },
  key?: string,
): void {
  if (key) record.ids.set(key.toLowerCase(), space.id);
  if (!space.slug) return;
  record.ids.set(space.slug, space.id);
  record.slugs.set(space.id, space.slug);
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

export function spaceKeys(record: SpaceKeyRecord, shownKey: string | null): SpaceKeys {
  const idOf = (key: string) => {
    const lower = key.toLowerCase();
    return UUID.test(lower) ? lower : (record.ids.get(lower) ?? null);
  };
  return {
    idOf,
    keyOf: (projectId) =>
      shownKey !== null && idOf(shownKey) === projectId
        ? shownKey
        : (record.slugs.get(projectId) ?? projectId),
  };
}

/** The keys as the address bar stands now, for code that runs outside render. */
export function routerSpaceKeys(router: AnyRouter): SpaceKeys {
  return spaceKeys(router.options.context.spaceKeys, urlSpaceKey(router.history.location.pathname));
}

export function useSpaceKeyRecord(): SpaceKeyRecord {
  return useRouter().options.context.spaceKeys;
}

export function useSpaceKeys(): SpaceKeys {
  const record = useSpaceKeyRecord();
  const shownKey = useRouterState({ select: (state) => urlSpaceKey(state.location.pathname) });
  return useMemo(() => spaceKeys(record, shownKey), [record, shownKey]);
}
