import { randomUUID } from "node:crypto";
import { makeAddress } from "@meridian/contracts";
import type { OutputKind } from "@meridian/contracts/outputs";
import { classifyFiletype } from "@meridian/contracts/protocol";
import type { UserId } from "@meridian/contracts/runtime";
import {
  documents,
  outputTargets,
  spaceMounts,
  spaceSnapshotItems,
  spaceSnapshots,
  treeNodes,
} from "@meridian/database/schema";
import { splitFrontmatter } from "@meridian/markup/frontmatter";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { createError } from "nitro/h3";
import {
  currentDrizzleDb,
  runInDrizzleTransaction,
  runInRootDrizzleReadSnapshot,
} from "../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../collab/index.js";
import { requireSpaceRole } from "../projects/index.js";
import {
  drawObjectKey,
  type ObjectStorePort,
  objectStoreKeyFromStorageUrl,
} from "../storage/index.js";
import {
  captureSnapshotInventory,
  type OutputSource,
  requireReadableMounts,
} from "./snapshot-inventory.js";
import { SnapshotLinkScope } from "./snapshot-link-scope.js";

export type SnapshotDependencies = OutputSource & {
  collab: Pick<CollabDomain, "readForExport">;
  objects: Pick<ObjectStorePort, "copy" | "delete">;
};

type Target = typeof outputTargets.$inferSelect;
type Item = typeof spaceSnapshotItems.$inferInsert;

function publishesBrowserAsset(kind: OutputKind): boolean {
  switch (kind) {
    case "review":
    case "serial":
    case "blog":
    case "web-game":
    case "roleplay":
      return true;
    case "video-export":
      return false;
  }
}

export async function publishSnapshot(deps: SnapshotDependencies, output: Target, actor: UserId) {
  const captured = await runInRootDrizzleReadSnapshot(deps.db, async () => {
    await requireSpaceRole(deps, output.spaceId, actor, "edit");
    return captureSnapshotInventory(deps, output, actor);
  });

  const id = randomUUID();
  const keys: string[] = [];
  let excludedLinkCount = 0;
  const items: Item[] = [];
  const documentVersions: Record<string, string> = {};
  try {
    for (const file of captured.files) {
      const { storageUrl, mimeType, hasPreview, path, ...identity } = file;
      const item = { ...identity, snapshotId: id, orderIndex: items.length };
      if (storageUrl) {
        const from = objectStoreKeyFromStorageUrl(storageUrl);
        if (!from) throw new Error("Invalid storage URL for snapshot asset");
        const sourceKey =
          (publishesBrowserAsset(output.kind)
            ? drawObjectKey({ key: from, mimeType, hasPreview })
            : null) ?? from;
        const storageKey = `outputs/${id}/${item.itemKey}`;
        keys.push(storageKey);
        let copy = await deps.objects.copy(sourceKey, storageKey);
        if (!copy.ok && sourceKey !== from && copy.error.code === "not_found")
          copy = await deps.objects.copy(from, storageKey);
        if (!copy.ok)
          throw createError({ statusCode: 502, message: "Could not copy an included asset" });
        items.push({
          ...item,
          kind: "asset",
          storageKey,
          mime: copy.value.mimeType,
          size: copy.value.sizeBytes,
        });
      } else {
        const scope = new SnapshotLinkScope(captured, makeAddress({ kind: "space" }, path));
        const cut = await deps.collab.readForExport(file.sourceDocumentId, scope);
        if (!cut.ok)
          throw createError({ statusCode: 409, message: "Could not read an included document" });
        excludedLinkCount += scope.excludedLinkCount;
        const filetype = classifyFiletype(file.filetype);
        const markdown =
          filetype.kind === "tracked" && filetype.schemaType === "code"
            ? cut.value.markdown
            : splitFrontmatter(cut.value.markdown).body;
        items.push({ ...item, kind: "document", markdown, size: Buffer.byteLength(markdown) });
        documentVersions[item.itemKey] = Buffer.from(cut.value.version).toString("base64url");
      }
    }

    return await runInDrizzleTransaction(
      deps.db,
      {
        label: "outputs.publish",
        writeKeys: { projects: [output.spaceId, ...captured.pickedMounts.values()] },
      },
      async () => {
        const tx = currentDrizzleDb(deps.db);
        await Promise.all([
          requireSpaceRole(deps, output.spaceId, actor, "edit"),
          requireReadableMounts(deps, actor, captured.pickedMounts.values()),
        ]);
        const [current] = await tx
          .select()
          .from(outputTargets)
          .where(
            and(
              eq(outputTargets.id, output.id),
              eq(outputTargets.spaceId, output.spaceId),
              isNull(outputTargets.revokedAt),
            ),
          );
        if (!current) throw createError({ statusCode: 404, message: "Output not found" });
        if (JSON.stringify(current.includeNodeIds) !== JSON.stringify(output.includeNodeIds))
          throw createError({
            statusCode: 409,
            message: "Output selection changed during publish",
          });
        if (captured.pickedMounts.size) {
          const mounts = await tx
            .select({ id: spaceMounts.nodeId, target: spaceMounts.targetSpaceId })
            .from(spaceMounts)
            .innerJoin(treeNodes, eq(treeNodes.id, spaceMounts.nodeId))
            .where(
              and(
                eq(spaceMounts.spaceId, output.spaceId),
                isNull(treeNodes.trashRecord),
                inArray(spaceMounts.nodeId, [
                  ...captured.pickedMounts.keys(),
                ] as (typeof spaceMounts.$inferSelect.nodeId)[]),
              ),
            );
          if (
            mounts.length !== captured.pickedMounts.size ||
            mounts.some(({ id, target }) => captured.pickedMounts.get(id) !== target)
          )
            throw createError({
              statusCode: 422,
              message: "An included mount is no longer attached",
            });
        }
        const documentIds = captured.files
          .filter((file) => !file.storageUrl)
          .map((file) => file.sourceDocumentId);
        if (documentIds.length) {
          const [available] = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(documents)
            .where(and(inArray(documents.id, documentIds), isNull(documents.contentPurgedAt)));
          if (available.count !== documentIds.length)
            throw createError({
              statusCode: 409,
              message: "An included document was purged during publish",
            });
        }
        const [{ version }] = await tx
          .select({ version: sql<number>`coalesce(max(${spaceSnapshots.versionNumber}), 0) + 1` })
          .from(spaceSnapshots)
          .where(eq(spaceSnapshots.outputTargetId, output.id));
        const [snapshot] = await tx
          .insert(spaceSnapshots)
          .values({
            id,
            outputTargetId: output.id,
            spaceId: output.spaceId,
            versionNumber: version,
            createdBy: actor,
            manifest: {
              ...captured.manifest,
              entryPath: output.kind === "web-game" ? output.config.entryPath : undefined,
              documentVersions,
              excludedLinkCount,
            },
          })
          .returning();
        for (let start = 0; start < items.length; start += 1000)
          await tx.insert(spaceSnapshotItems).values(items.slice(start, start + 1000));
        await tx
          .update(outputTargets)
          .set({ publishedSnapshotId: id, updatedAt: new Date() })
          .where(eq(outputTargets.id, output.id));
        return snapshot;
      },
    );
  } catch (error) {
    await Promise.allSettled(keys.map((key) => deps.objects.delete(key)));
    throw error;
  }
}
