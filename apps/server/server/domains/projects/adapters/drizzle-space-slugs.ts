import type { ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { issuedSlugs } from "@meridian/database/schema";
import { and, eq, max, sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import { isUuid } from "../../../shared/uuid.js";
import { firstSpaceSlugSuffix, spaceSlug, spaceSlugBase } from "../domain/space-slug.js";
import type { SluggedSpace, SpaceSlugs } from "../ports/space-slugs.js";

const SCOPE = "space";
// Each lost race moves past every number tried so far; this many losses in one issue is a bug.
const MAX_ATTEMPTS = 20;

export function createDrizzleSpaceSlugs(db: Database): SpaceSlugs {
  async function issuedFor(target: string, base: string): Promise<string | null> {
    const [row] = await currentDrizzleDb(db)
      .select({ slug: issuedSlugs.slug })
      .from(issuedSlugs)
      .where(
        and(
          eq(issuedSlugs.scope, SCOPE),
          eq(issuedSlugs.target, target),
          eq(issuedSlugs.base, base),
        ),
      );
    return row?.slug ?? null;
  }

  async function issue(space: SluggedSpace): Promise<string> {
    const base = spaceSlugBase(space.name);
    let lastTried = 0;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      // A concurrent issue for this Space waits on the unique (scope, target, base), then this
      // re-read returns its slug; a slug another Space or base holds leaves nothing, so try past it.
      const existing = await issuedFor(space.id, base);
      if (existing) return existing;
      const tx = currentDrizzleDb(db);
      const [row] = await tx
        .select({ top: max(issuedSlugs.suffix) })
        .from(issuedSlugs)
        .where(and(eq(issuedSlugs.scope, SCOPE), eq(issuedSlugs.base, base)));
      const suffix = Math.max(row?.top ?? 0, lastTried, firstSpaceSlugSuffix(base) - 1) + 1;
      lastTried = suffix;
      await tx
        .insert(issuedSlugs)
        .values({ scope: SCOPE, slug: spaceSlug(base, suffix), base, suffix, target: space.id })
        .onConflictDoNothing();
    }
    throw new Error(`No slug issued for Space ${space.id} after ${MAX_ATTEMPTS} attempts`);
  }

  return {
    issue,
    async withSlugs(spaces) {
      if (spaces.length === 0) return [];
      const slugs = new Map<string, string>();
      const bases = spaces.map((space) => ({ id: space.id, base: spaceSlugBase(space.name) }));
      const pairs = sql.join(
        bases.map(({ id, base }) => sql`(${id}, ${base})`),
        sql`, `,
      );
      const rows = await currentDrizzleDb(db)
        .select({ target: issuedSlugs.target, slug: issuedSlugs.slug })
        .from(issuedSlugs)
        .where(
          and(
            eq(issuedSlugs.scope, SCOPE),
            sql`(${issuedSlugs.target}, ${issuedSlugs.base}) IN (${pairs})`,
          ),
        );
      for (const row of rows) slugs.set(row.target, row.slug);
      const slugged = [];
      for (const space of spaces) {
        slugged.push({ ...space, slug: slugs.get(space.id) ?? (await issue(space)) });
      }
      return slugged;
    },
    async resolve(key) {
      const trimmed = key.trim();
      if (isUuid(trimmed)) return trimmed.toLowerCase() as ProjectId;
      const [row] = await currentDrizzleDb(db)
        .select({ target: issuedSlugs.target })
        .from(issuedSlugs)
        .where(and(eq(issuedSlugs.scope, SCOPE), eq(issuedSlugs.slug, trimmed.toLowerCase())));
      return (row?.target as ProjectId | undefined) ?? null;
    },
  };
}
