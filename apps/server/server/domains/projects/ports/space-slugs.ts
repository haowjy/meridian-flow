import type { ProjectId } from "@meridian/contracts/runtime";

export type SluggedSpace = { id: ProjectId; name: string };

export interface ResolvedSpaceSlug {
  projectId: ProjectId;
  /** True for a UUID or the Space's current slug; false for a redirecting old slug. */
  current: boolean;
  /** The Space's current slug when resolved by slug (`null` for a UUID or a deleted Space). */
  currentSlug: string | null;
}

/**
 * Space slugs: readable names unique Flow-wide while current. An old slug redirects until another
 * Space claims it; deleting a Space clears `current` so its slug can be taken.
 */
export interface SpaceSlugs {
  /**
   * The slug for the Space's current title, issued or reused under the Space's row lock. Joins
   * the caller's transaction via a savepoint, so create and rename return a slug that rolls back
   * with them. Returns `null` when the Space is deleted or missing.
   */
  issue(spaceId: ProjectId): Promise<string | null>;
  /** Clears `current` on the Space's slug (called on delete). */
  release(spaceId: ProjectId): Promise<void>;
  /**
   * The Spaces with their current slugs: lock-free when the current row matches the title read,
   * issuing under the Space's row lock only as backfill when missing or stale.
   */
  withSlugs<T extends SluggedSpace>(
    spaces: readonly T[],
  ): Promise<Array<T & { slug: string | null }>>;
  /**
   * The Space a key names today: a UUID as given, else the current holder of `slug` (current or
   * redirecting old slug) with whether it is current and the Space's current slug. Checks no
   * access: the caller checks the reader may read it.
   */
  resolve(key: string): Promise<ResolvedSpaceSlug | null>;
}
