import type { ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { slugs } from "@meridian/database/schema";
import { and, eq, inArray } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { issueSpaceSlug, releaseSpaceSlug, spaceSlugBase } from "../../../shared/space-slugs.js";
import { isUuid } from "../../../shared/uuid.js";
import type { SpaceSlugs } from "../ports/space-slugs.js";

const SCOPE = "space";

export function createDrizzleSpaceSlugs(db: Database): SpaceSlugs {
  return {
    issue(spaceId) {
      return issueSpaceSlug(currentDrizzleDb(db), spaceId);
    },
    release(spaceId) {
      return releaseSpaceSlug(currentDrizzleDb(db), spaceId);
    },
    async withSlugs(spaces) {
      if (spaces.length === 0) return [];
      const bases = new Map(spaces.map((space) => [space.id, spaceSlugBase(space.name)]));
      const rows = await currentDrizzleDb(db)
        .select({ target: slugs.target, slug: slugs.slug, base: slugs.base })
        .from(slugs)
        .where(
          and(
            eq(slugs.scope, SCOPE),
            inArray(
              slugs.target,
              spaces.map((space) => space.id),
            ),
            eq(slugs.current, true),
          ),
        );
      const current = new Map<string, string>();
      for (const row of rows) {
        if (row.base === bases.get(row.target)) current.set(row.target, row.slug);
      }
      const slugged = [];
      for (const space of spaces) {
        slugged.push({
          ...space,
          slug: current.get(space.id) ?? (await issueSpaceSlug(currentDrizzleDb(db), space.id)),
        });
      }
      return slugged;
    },
    async resolve(key) {
      const trimmed = key.trim();
      if (isUuid(trimmed)) return trimmed.toLowerCase() as ProjectId;
      const [row] = await currentDrizzleDb(db)
        .select({ target: slugs.target })
        .from(slugs)
        .where(and(eq(slugs.scope, SCOPE), eq(slugs.slug, trimmed.toLowerCase())));
      return (row?.target as ProjectId | undefined) ?? null;
    },
  };
}
