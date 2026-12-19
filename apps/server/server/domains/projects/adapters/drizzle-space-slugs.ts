import type { ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { issuedSlugs } from "@meridian/database/schema";
import { and, eq, sql } from "drizzle-orm";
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

  // One query sees both rows issued for this base (via issued_slugs_base_suffix) and slugs held
  // by other bases (`Book 2`..`Book 21` holding `book-2`..`book-21`, via an index-only scan on
  // the C-collated primary key range `[base, base.)`, where `-` (0x2D) is the lowest slug char),
  // so attempts are spent only on real concurrent races.
  async function highestTakenSuffix(base: string): Promise<number> {
    const [row] = await currentDrizzleDb(db).execute<{ top: number }>(sql`
      SELECT GREATEST(
        COALESCE(
          (SELECT max(${issuedSlugs.suffix}) FROM ${issuedSlugs}
           WHERE ${issuedSlugs.scope} = ${SCOPE} AND ${issuedSlugs.base} = ${base}),
          0
        ),
        COALESCE(
          (SELECT max(
             CASE
               WHEN ${issuedSlugs.slug} = ${base} THEN 1
               WHEN substring(${issuedSlugs.slug} FROM ${base.length + 1} FOR 1) = '-'
                 AND substring(${issuedSlugs.slug} FROM ${base.length + 2}) ~ '^[1-9][0-9]{0,8}$'
                 THEN substring(${issuedSlugs.slug} FROM ${base.length + 2})::integer
             END
           )
           FROM ${issuedSlugs}
           WHERE ${issuedSlugs.scope} = ${SCOPE}
             AND ${issuedSlugs.slug} >= ${base}
             AND ${issuedSlugs.slug} < ${`${base}.`}
          ),
          0
        )
      ) AS top
    `);
    return Number(row?.top ?? 0);
  }

  async function issue(space: SluggedSpace): Promise<string> {
    const base = spaceSlugBase(space.name);
    let lastTried = 0;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      // A concurrent issue for this Space waits on the unique (scope, target, base), then this
      // re-read returns its slug; a slug another Space won leaves nothing, so try past it.
      const existing = await issuedFor(space.id, base);
      if (existing) return existing;
      const top = await highestTakenSuffix(base);
      const suffix = Math.max(top, lastTried, firstSpaceSlugSuffix(base) - 1) + 1;
      lastTried = suffix;
      const [inserted] = await currentDrizzleDb(db)
        .insert(issuedSlugs)
        .values({ scope: SCOPE, slug: spaceSlug(base, suffix), base, suffix, target: space.id })
        .onConflictDoNothing()
        .returning({ slug: issuedSlugs.slug });
      if (inserted) return inserted.slug;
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
