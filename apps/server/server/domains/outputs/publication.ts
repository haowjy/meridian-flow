import { createHash } from "node:crypto";
import { outputSlug, type PublicOutput, type PublicOutputItem } from "@meridian/contracts/outputs";
import type { Database } from "@meridian/database";
import {
  outputTargets,
  outputTokens,
  projects,
  spaceSnapshotItems,
  spaceSnapshots,
} from "@meridian/database/schema";
import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { createError } from "nitro/h3";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";

export const outputTokenPattern = /^out_[A-Za-z0-9_-]{43}$/;

export function hashOutputToken(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function outputNotFound(): never {
  throw createError({ statusCode: 404, message: "Output not found" });
}

export function activeOutputTarget() {
  return and(isNull(outputTargets.revokedAt), isNull(projects.deletedAt));
}

export function createPublicationReader(db: Database) {
  const tx = () => currentDrizzleDb(db);

  async function resolve(credential: string, expectedSnapshotId?: string) {
    const select = tx()
      .select({
        target: outputTargets,
        snapshot: spaceSnapshots,
        token: { id: outputTokens.id, label: outputTokens.label },
      })
      .from(outputTargets)
      .innerJoin(projects, eq(projects.id, outputTargets.spaceId))
      .innerJoin(
        spaceSnapshots,
        and(
          eq(spaceSnapshots.id, outputTargets.publishedSnapshotId),
          eq(spaceSnapshots.outputTargetId, outputTargets.id),
          eq(spaceSnapshots.spaceId, outputTargets.spaceId),
        ),
      );

    const [row] = outputTokenPattern.test(credential)
      ? await select
          .innerJoin(outputTokens, eq(outputTokens.outputTargetId, outputTargets.id))
          .where(
            and(
              activeOutputTarget(),
              eq(outputTokens.tokenHash, hashOutputToken(credential)),
              isNull(outputTokens.revokedAt),
              or(isNull(outputTokens.expiresAt), gt(outputTokens.expiresAt, sql`now()`)),
              or(
                and(eq(outputTargets.access, "unlisted"), eq(outputTokens.kind, "unlisted")),
                and(eq(outputTargets.access, "invite-only"), eq(outputTokens.kind, "invite")),
              ),
            ),
          )
      : outputSlug.safeParse(credential).success
        ? await select
            .leftJoin(outputTokens, sql`false`)
            .where(
              and(
                activeOutputTarget(),
                eq(outputTargets.access, "public"),
                eq(outputTargets.slug, credential),
              ),
            )
        : [];
    if (!row || (expectedSnapshotId !== undefined && row.snapshot.id !== expectedSnapshotId))
      return outputNotFound();
    return row;
  }

  function items(snapshotId: string) {
    return tx()
      .select()
      .from(spaceSnapshotItems)
      .where(eq(spaceSnapshotItems.snapshotId, snapshotId))
      .orderBy(asc(spaceSnapshotItems.orderIndex));
  }

  async function item(snapshotId: string, itemKey: string, kind: "document" | "asset") {
    const [file] = await tx()
      .select()
      .from(spaceSnapshotItems)
      .where(
        and(
          eq(spaceSnapshotItems.snapshotId, snapshotId),
          eq(spaceSnapshotItems.itemKey, itemKey),
          eq(spaceSnapshotItems.kind, kind),
        ),
      );
    return file ?? outputNotFound();
  }

  async function metadata(credential: string): Promise<PublicOutput> {
    const { target, snapshot } = await resolve(credential);
    const { kind, title, slug, access, config } = target;
    return {
      output: { kind, title, slug, access, description: config.description ?? null },
      snapshot: {
        id: snapshot.id,
        versionNumber: snapshot.versionNumber,
        createdAt: snapshot.createdAt.toISOString(),
        navTree: snapshot.manifest.navTree,
      },
      capabilities: { comments: config.allowComments !== false, rss: supportsRss(target) },
    };
  }

  async function document(
    credential: string,
    itemKey: string,
    expectedSnapshotId?: string,
  ): Promise<PublicOutputItem> {
    const { snapshot } = await resolve(credential, expectedSnapshotId);
    const { title, markdown, mime, size, orderIndex } = await item(
      snapshot.id,
      itemKey,
      "document",
    );
    if (markdown === null) throw new Error("Snapshot document has no content");
    return { item: { itemKey, kind: "document", title, markdown, mime, size, orderIndex } };
  }

  function inventory(snapshotId: string) {
    const { itemKey, orderIndex, kind, mime, size, storageKey, title, filetype } =
      spaceSnapshotItems;
    return tx()
      .select({ itemKey, orderIndex, kind, mime, size, storageKey, title, filetype })
      .from(spaceSnapshotItems)
      .where(eq(spaceSnapshotItems.snapshotId, snapshotId))
      .orderBy(asc(orderIndex));
  }

  async function snapshotFor(target: typeof outputTargets.$inferSelect) {
    if (!target.publishedSnapshotId) return outputNotFound();
    const [snapshot] = await tx()
      .select()
      .from(spaceSnapshots)
      .where(
        and(
          eq(spaceSnapshots.id, target.publishedSnapshotId),
          eq(spaceSnapshots.outputTargetId, target.id),
          eq(spaceSnapshots.spaceId, target.spaceId),
        ),
      );
    return snapshot ?? outputNotFound();
  }

  return { resolve, metadata, document, item, items, inventory, snapshotFor };
}

export type Publication = ReturnType<typeof createPublicationReader>;
export type PublishedOutput = Awaited<ReturnType<Publication["resolve"]>>;

function supportsRss(target: typeof outputTargets.$inferSelect) {
  return target.access === "public" && (target.kind === "serial" || target.kind === "blog");
}

function xml(value: string) {
  return (
    value
      // biome-ignore lint/suspicious/noControlCharactersInRegex: XML 1.0 permits tabs and line endings.
      .replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&apos;")
  );
}

export async function outputRss(publication: Publication, credential: string, origin: string) {
  const { target, snapshot } = await publication.resolve(credential);
  if (!supportsRss(target) || !target.slug) return outputNotFound();
  const url = new URL(`/o/${target.slug}`, origin).href;
  const entries = (await publication.items(snapshot.id)).flatMap((item) => {
    if (item.kind !== "document") return [];
    const link = xml(`${url}?item=${encodeURIComponent(item.itemKey)}`);
    return [
      `<item><title>${xml(item.title)}</title><link>${link}</link><guid>${link}</guid><description>${xml(item.markdown ?? "")}</description><pubDate>${snapshot.createdAt.toUTCString()}</pubDate></item>`,
    ];
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${xml(target.title)}</title><link>${xml(url)}</link><description>${xml(target.config.description ?? target.title)}</description><lastBuildDate>${snapshot.createdAt.toUTCString()}</lastBuildDate>${entries.join("")}</channel></rss>\n`;
}
