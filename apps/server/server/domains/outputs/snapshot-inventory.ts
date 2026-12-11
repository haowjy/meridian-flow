import { classifyDocumentKind, hiddenEntry } from "@meridian/contracts";
import type { OutputTargetSummary, SnapshotNavNode } from "@meridian/contracts/outputs";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import {
  documentSuccessions,
  documents,
  linkAheadRefs,
  projects,
  spaceMounts,
} from "@meridian/database/schema";
import {
  childrenOf,
  LIVE,
  ROOT,
  replayView,
  segmentOf,
  type TreeProjection,
} from "@meridian/project-tree";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { LoroDoc } from "loro-crdt";
import { createError } from "nitro/h3";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { getSpaceRole, type ProjectRepository } from "../projects/index.js";
import type { TreeListStore } from "../tree/index.js";
import type { SnapshotLinkTarget } from "./snapshot-link-scope.js";

export type OutputSource = {
  db: Database;
  projects: Pick<ProjectRepository, "findForMember">;
  tree: Pick<TreeListStore, "readSince">;
};

type Entry = {
  id: string;
  title: string;
  segment: string;
  path: string;
  filetype: string | null;
} & ({ kind: "asset" | "document" | "mount" } | { kind: "folder"; children: Entry[] });

const unavailable = () =>
  createError({ statusCode: 422, message: "An included mount is no longer attached" });

export async function requireReadableMounts(
  source: OutputSource,
  actor: UserId,
  spaceIds: Iterable<ProjectId>,
) {
  const roles = await Promise.all(
    [...new Set(spaceIds)].map((id) => getSpaceRole(source, id, actor)),
  );
  if (roles.some((role) => role === null))
    throw createError({ statusCode: 403, message: "You cannot read an included mounted Space" });
}

export async function captureSnapshotInventory(
  source: OutputSource,
  output: Pick<OutputTargetSummary, "spaceId" | "includeNodeIds">,
  actor: UserId,
) {
  const tx = currentDrizzleDb(source.db);
  const spaceId = output.spaceId as ProjectId;
  async function readTree(id: ProjectId) {
    const [space] = await tx
      .select({ title: projects.name, listId: projects.treeListId })
      .from(projects)
      .where(and(eq(projects.id, id), isNull(projects.deletedAt)));
    if (!space) throw unavailable();
    const { update, version } = await source.tree.readSince({
      listId: space.listId,
      version: new Uint8Array(),
    });
    const doc = new LoroDoc();
    try {
      doc.import(update);
      return {
        projection: replayView(doc, LIVE),
        title: space.title,
        version: Buffer.from(version).toString("base64url"),
      };
    } finally {
      doc.free();
    }
  }

  const [root, mounts] = await Promise.all([
    readTree(spaceId),
    tx
      .select({ nodeId: spaceMounts.nodeId, targetSpaceId: spaceMounts.targetSpaceId })
      .from(spaceMounts)
      .where(eq(spaceMounts.spaceId, spaceId)),
  ]);
  const mountsByNode = new Map(mounts.map((mount) => [mount.nodeId as string, mount]));
  const selected = new Set(output.includeNodeIds);
  for (const id of selected) {
    const node = root.projection.nodes.get(id);
    if (node?.kind === "mount" && (node.trashed || node.purged)) throw unavailable();
    if (!node && mountsByNode.has(id)) throw unavailable();
  }

  const linkTargets = new Map<DocumentId, SnapshotLinkTarget>();
  function walk(
    projection: TreeProjection,
    parent: string,
    parentPath: string,
    included: boolean,
    mountsAllowed: boolean,
  ): Entry[] {
    return childrenOf(projection, parent).flatMap((node): Entry[] => {
      if (node.purged) return [];
      const segment = segmentOf(node);
      const path = parentPath ? `${parentPath}/${segment}` : segment;

      const take = !hiddenEntry(path) && (included || selected.has(node.id));
      const entry = {
        id: node.id,
        title: node.name,
        segment,
        path,
        filetype: node.filetype ?? null,
      };
      if (node.kind === "folder") {
        const children = walk(projection, node.id, path, take, mountsAllowed);
        return take || children.length ? [{ ...entry, kind: "folder", children }] : [];
      }
      if (node.kind === "document" || node.kind === "file") {
        const kind = classifyDocumentKind(path);
        linkTargets.set(node.id as DocumentId, {
          kind: kind === "note" ? "note" : "unpublished",
        });
      }
      if (!take) return [];
      if (node.kind === "mount") {
        if (!mountsAllowed) return [];
        const mount = mountsByNode.get(node.id);
        if (!mount) throw unavailable();
        pickedMounts.set(node.id as DocumentId, mount.targetSpaceId);
      }
      return [{ ...entry, kind: node.kind === "file" ? "asset" : node.kind }];
    });
  }

  const pickedMounts = new Map<DocumentId, ProjectId>();
  const rootNodes = walk(root.projection, ROOT, "", false, true);

  await requireReadableMounts(source, actor, pickedMounts.values());
  const worlds = new Map(
    await Promise.all(
      [...new Set(pickedMounts.values())].map(async (id) => [id, await readTree(id)] as const),
    ),
  );
  const mountedSpaces: { spaceId: ProjectId; alias: string; title: string; treeVersion: string }[] =
    [];
  const placed = new Map<
    DocumentId,
    {
      kind: "asset" | "document";
      title: string;
      path: string;
      sourceSpaceId: ProjectId;
      filetype: string | null;
    }
  >();
  function toNav(nodes: Entry[], owner: ProjectId): SnapshotNavNode[] {
    return nodes.map((node) => {
      const { title, segment, path, kind } = node;
      if (kind === "folder") return { title, segment, kind, children: toNav(node.children, owner) };
      const id = node.id as DocumentId;
      if (kind === "mount") {
        const target = pickedMounts.get(id);
        const world = target && worlds.get(target);
        if (!target || !world) throw new Error("Captured mount has no tree");
        mountedSpaces.push({
          spaceId: target,
          alias: segment,
          title: world.title,
          treeVersion: world.version,
        });
        return {
          title,
          segment,
          kind,
          children: toNav(walk(world.projection, ROOT, "", true, false), target),
        };
      }
      placed.set(id, {
        kind,
        title,
        path,
        sourceSpaceId: owner,
        filetype: kind === "document" ? node.filetype : null,
      });
      return { kind, title, segment, itemKey: id };
    });
  }

  const navTree = toNav(rootNodes, spaceId);
  const rows = placed.size
    ? await tx
        .select({
          id: documents.id,
          spaceId: documents.projectId,
          storageUrl: documents.storageUrl,
          mimeType: documents.mimeType,
          hasPreview: documents.hasPreview,
          contentPurgedAt: documents.contentPurgedAt,
        })
        .from(documents)
        .where(inArray(documents.id, [...placed.keys()]))
    : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const files = [...placed].map(([id, placement]) => {
    const row = byId.get(id);
    if (
      row?.spaceId !== placement.sourceSpaceId ||
      row.contentPurgedAt ||
      Boolean(row.storageUrl) !== (placement.kind === "asset")
    )
      throw createError({ statusCode: 409, message: "An included file is no longer available" });
    return {
      ...placement,
      nodeId: id,
      itemKey: id,
      sourceDocumentId: id,
      storageUrl: row.storageUrl,
      mimeType: row.mimeType,
      hasPreview: row.hasPreview,
    };
  });
  for (const file of files)
    linkTargets.set(file.sourceDocumentId, { kind: file.kind, key: file.itemKey });
  const targetIds = [...linkTargets].flatMap(([id, target]) =>
    target.kind === "unpublished" ? [] : [id],
  );
  const aliases = targetIds.length
    ? await tx.execute<{ old_id: DocumentId; item_id: DocumentId }>(sql`
    WITH RECURSIVE aliases(old_id, item_id) AS (
      SELECT id, id FROM ${documents} WHERE ${inArray(documents.id, targetIds)}
      UNION
      SELECT ${documentSuccessions.oldDocumentId}, aliases.item_id
      FROM ${documentSuccessions}
      JOIN aliases ON ${documentSuccessions.newDocumentId} = aliases.old_id
      WHERE NOT (${inArray(documentSuccessions.oldDocumentId, targetIds)})
    )
    SELECT old_id, item_id FROM aliases WHERE old_id <> item_id
  `)
    : [];
  for (const { old_id, item_id } of aliases) {
    const target = linkTargets.get(item_id);
    if (target) linkTargets.set(old_id, target);
  }
  const linkIds = [...targetIds, ...aliases.map((alias) => alias.old_id)];
  const aheads = linkIds.length
    ? await tx
        .select({ id: linkAheadRefs.aheadId, documentId: linkAheadRefs.settledDocumentId })
        .from(linkAheadRefs)
        .where(inArray(linkAheadRefs.settledDocumentId, linkIds))
    : [];
  return {
    files,
    linkTargets,
    settledAheads: new Map(
      aheads.flatMap(({ id, documentId }) => (documentId ? [[id, documentId]] : [])),
    ),
    pickedMounts,
    manifest: { rootTreeVersion: root.version, mountedSpaces, navTree },
  };
}
