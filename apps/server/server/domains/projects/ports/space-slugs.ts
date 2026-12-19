import type { ProjectId } from "@meridian/contracts/runtime";

export type SluggedSpace = { id: ProjectId; name: string };

/**
 * Space slugs: readable names unique Flow-wide while current. An old slug redirects until another
 * Space claims it; deleting a Space clears `current` so its slug can be taken.
 */
export interface SpaceSlugs {
  /**
   * The slug for the Space's current title, issued or reused now. Joins the caller's transaction
   * via a savepoint, so create and rename return a slug that rolls back with them.
   */
  issue(space: SluggedSpace): Promise<string>;
  /** Clears `current` on the Space's slug (called on delete). */
  release(spaceId: ProjectId): Promise<void>;
  /**
   * The Spaces with their current slugs, issuing (one Space at a time) only as backfill when a
   * Space has no current row or its current row was made for another title.
   */
  withSlugs<T extends SluggedSpace>(spaces: readonly T[]): Promise<Array<T & { slug: string }>>;
  /**
   * The Space a key names today: a UUID as given, else the current holder of `slug` (current or
   * redirecting old slug). Checks no access: the caller checks the reader may read it.
   */
  resolve(key: string): Promise<ProjectId | null>;
}
