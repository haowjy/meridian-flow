import type { ProjectId } from "@meridian/contracts/runtime";
import { projects, slugs } from "@meridian/database/schema";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { type DrizzleDb, sqlState } from "./drizzle-transaction.js";
import { slugify } from "./slugify.js";
import { isUuid } from "./uuid.js";

const SCOPE = "space";
const MAX_BASE = 40;
// Each lost race moves past every number tried so far; this many losses in one issue is a bug.
const MAX_ATTEMPTS = 20;

class RetrySlugIssue extends Error {}

/** The slug a title makes before any suffix: lowercase `a-z`, `0-9` and single inner hyphens. */
export function spaceSlugBase(title: string): string {
  return slugify(title, { maxLength: MAX_BASE, fallback: "space" });
}

/** The first suffix a base may take: `new` (the `/spaces/new` route) and UUID-shaped bases start at 2. */
export function firstSpaceSlugSuffix(base: string): number {
  return base === "new" || isUuid(base) ? 2 : 1;
}

// One index-only scan on the C-collated primary key range `[base, base.)` (where `-` (0x2D) is
// the lowest slug char) finds the highest numeric tail held by any base (`Book 2`..`Book 21`
// holding `book-2`..`book-21`) and increments it in SQL as an unbounded `numeric`, so attempts
// are spent only on real concurrent races.
async function nextNumberedSlug(tx: DrizzleDb, base: string): Promise<string> {
  const [row] = await tx.execute<{ next: string }>(sql`
    SELECT (
      GREATEST(
        COALESCE(
          max(
            CASE
              WHEN ${slugs.slug} = ${base} THEN 1::numeric
              WHEN substr(${slugs.slug}, ${base.length + 1}::integer, 1) = '-'
                AND substr(${slugs.slug}, ${base.length + 2}::integer) ~ '^[1-9][0-9]*$'
                THEN substr(${slugs.slug}, ${base.length + 2}::integer)::numeric
            END
          ),
          1::numeric
        ),
        1::numeric
      ) + 1
    )::text AS next
    FROM ${slugs}
    WHERE ${slugs.scope} = ${SCOPE}
      AND ${slugs.slug} >= ${base}
      AND ${slugs.slug} < ${`${base}.`}
  `);
  return `${base}-${row?.next ?? "2"}`;
}

/**
 * Issues or reuses the Space's current slug in a short transaction (or savepoint when `dbOrTx`
 * is already a transaction), serialized per Space by locking its `projects` row first:
 * 0. Lock `projects` (`FOR UPDATE`) and read the current title and deletion state; deleted or
 *    missing Spaces get `null`.
 * 1. Reuse the Space's own row for its current base, making it current.
 * 2. Otherwise claim the bare base if absent or not current (insert, or conditional takeover).
 * 3. Otherwise insert the next number past any existing numeric tail.
 */
export async function issueSpaceSlug(
  dbOrTx: DrizzleDb,
  spaceId: ProjectId,
): Promise<string | null> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    try {
      return await dbOrTx.transaction(async (tx) => {
        const [project] = await tx
          .select({ name: projects.name, deletedAt: projects.deletedAt })
          .from(projects)
          .where(eq(projects.id, spaceId))
          .for("update");
        if (!project || project.deletedAt !== null) return null;

        const base = spaceSlugBase(project.name);
        const [own] = await tx
          .select({ slug: slugs.slug, current: slugs.current })
          .from(slugs)
          .where(and(eq(slugs.scope, SCOPE), eq(slugs.target, spaceId), eq(slugs.base, base)))
          .orderBy(desc(slugs.current), asc(slugs.issuedAt))
          .limit(1);
        if (own) {
          if (own.current) return own.slug;
          await tx
            .update(slugs)
            .set({ current: false })
            .where(and(eq(slugs.scope, SCOPE), eq(slugs.target, spaceId), eq(slugs.current, true)));
          const [reclaimed] = await tx
            .update(slugs)
            .set({ current: true, issuedAt: new Date() })
            .where(and(eq(slugs.scope, SCOPE), eq(slugs.slug, own.slug), eq(slugs.target, spaceId)))
            .returning({ slug: slugs.slug });
          if (reclaimed) return reclaimed.slug;
          throw new RetrySlugIssue();
        }

        await tx
          .update(slugs)
          .set({ current: false })
          .where(and(eq(slugs.scope, SCOPE), eq(slugs.target, spaceId), eq(slugs.current, true)));

        if (firstSpaceSlugSuffix(base) === 1) {
          const [inserted] = await tx
            .insert(slugs)
            .values({ scope: SCOPE, slug: base, base, target: spaceId, current: true })
            .onConflictDoNothing({ target: [slugs.scope, slugs.slug] })
            .returning({ slug: slugs.slug });
          if (inserted) return inserted.slug;

          const [taken] = await tx
            .update(slugs)
            .set({ target: spaceId, base, current: true, issuedAt: new Date() })
            .where(and(eq(slugs.scope, SCOPE), eq(slugs.slug, base), eq(slugs.current, false)))
            .returning({ slug: slugs.slug });
          if (taken) return taken.slug;
        }

        const next = await nextNumberedSlug(tx, base);
        const [inserted] = await tx
          .insert(slugs)
          .values({
            scope: SCOPE,
            slug: next,
            base,
            target: spaceId,
            current: true,
          })
          .onConflictDoNothing({ target: [slugs.scope, slugs.slug] })
          .returning({ slug: slugs.slug });
        if (inserted) return inserted.slug;
        throw new RetrySlugIssue();
      });
    } catch (error) {
      if (error instanceof RetrySlugIssue) continue;
      const state = sqlState(error);
      if (state === "23505" || state === "40P01") continue;
      throw error;
    }
  }
  throw new Error(`No slug issued for Space ${spaceId} after ${MAX_ATTEMPTS} attempts`);
}

/** Clears `current` on the Space's slug so another Space can take it over. */
export async function releaseSpaceSlug(dbOrTx: DrizzleDb, spaceId: ProjectId): Promise<void> {
  await dbOrTx
    .update(slugs)
    .set({ current: false })
    .where(and(eq(slugs.scope, SCOPE), eq(slugs.target, spaceId), eq(slugs.current, true)));
}
