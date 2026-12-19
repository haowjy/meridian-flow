import type { ProjectId } from "@meridian/contracts/runtime";

export type SluggedSpace = { id: ProjectId; name: string };

/**
 * Space slugs: one per title a Space has had, unique Flow-wide, never released. The Space's current
 * slug is the one issued for its current title.
 */
export interface SpaceSlugs {
  /**
   * The slug for the Space's current title, issued now if it has none. Joins the caller's
   * transaction, so create and rename return a slug that rolls back with them.
   */
  issue(space: SluggedSpace): Promise<string>;
  /**
   * The Spaces with their current slugs, issuing (one Space at a time) only for one that has none.
   * Call it outside any transaction.
   */
  withSlugs<T extends SluggedSpace>(spaces: readonly T[]): Promise<Array<T & { slug: string }>>;
  /**
   * The Space a key names: a UUID as given, else the target of any slug ever issued. Checks no
   * access: the caller checks the reader may read it.
   */
  resolve(key: string): Promise<ProjectId | null>;
}
