import { randomUUID } from "node:crypto";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts";
import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import type { AttachSpaceMountInput, UpdateSpaceMountInput } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { spaceMounts } from "@meridian/database/schema";
import { LIVE, ROOT, userActor } from "@meridian/project-tree";
import { and, eq } from "drizzle-orm";
import {
  currentDrizzleDb,
  requireWriteKeys,
  runInDrizzleTransaction,
} from "../../shared/drizzle-transaction.js";
import { isUuid } from "../../shared/uuid.js";
import type { FileAccessChanges } from "../file-policy/index.js";
import {
  accessibleSpace,
  activeSpaceMounts,
  projectSpaceMounts,
  type TreeListStore,
} from "../tree/index.js";

type Scope = { spaceId: string; userId: string };

export function createSpaceMounts(
  db: Database,
  tree: Pick<TreeListStore, "submit">,
  access?: Pick<FileAccessChanges, "publish">,
  onSpaceChanged?: (spaceId: ProjectId) => Promise<void>,
) {
  function change<T>(scope: Scope, projects: string[], operation: () => Promise<T>) {
    return runInDrizzleTransaction(
      db,
      {
        label: "space.mount",
        retryMissingWriteKeys: true,
        writeKeys: { projects: [scope.spaceId, ...projects] },
      },
      operation,
    );
  }

  return {
    list: ({ spaceId, userId }: Scope) => activeSpaceMounts(db, spaceId, userId),
    listForViewer: ({ spaceId, userId }: Scope) => projectSpaceMounts(db, spaceId, userId),
    async attach(scope: Scope, input: AttachSpaceMountInput) {
      if (!isUuid(input.targetSpaceId) || input.targetSpaceId === scope.spaceId) return null;
      return change(scope, [input.targetSpaceId], async () => {
        const [space, target] = await Promise.all([
          accessibleSpace(db, scope.userId, scope.spaceId, "edit"),
          accessibleSpace(db, scope.userId, input.targetSpaceId),
        ]);
        if (!space || !target || target.isPersonal) return null;
        const { result: nodeId } = await tree.submit({
          lists: [{ kind: "project", projectId: scope.spaceId }],
          make: ([{ writer }]) =>
            writer.create(LIVE, userActor(scope.userId), {
              node: randomUUID(),
              parent: ROOT,
              name:
                input.alias === undefined ? defaultAlias(target.name) : settleAlias(input.alias),
              kind: "mount",
            }).node as DocumentId,
        });
        await currentDrizzleDb(db)
          .insert(spaceMounts)
          .values({
            nodeId,
            spaceId: space.id,
            targetSpaceId: target.id,
            mode: input.mode,
            createdBy: scope.userId as UserId,
          });
        await access?.publish({ mountOriginId: scope.spaceId, mountTargetId: target.id });
        await onSpaceChanged?.(space.id);
        return { nodeId };
      });
    },
    async update(scope: Scope, nodeId: string, input: UpdateSpaceMountInput & { detach?: true }) {
      if (!isUuid(nodeId)) return false;
      const alias = input.alias === undefined ? undefined : settleAlias(input.alias);
      return change(scope, [], async () => {
        const tx = currentDrizzleDb(db);
        const where = and(
          eq(spaceMounts.nodeId, nodeId as DocumentId),
          eq(spaceMounts.spaceId, scope.spaceId as ProjectId),
        );
        const [space, [mount]] = await Promise.all([
          accessibleSpace(db, scope.userId, scope.spaceId, "edit"),
          tx.select({ targetSpaceId: spaceMounts.targetSpaceId }).from(spaceMounts).where(where),
        ]);
        if (!space || !mount) return false;
        requireWriteKeys({ projects: [mount.targetSpaceId] });
        if (alias !== undefined || input.detach || input.restore) {
          await tree.submit({
            lists: [{ kind: "project", projectId: scope.spaceId }],
            make: ([{ writer }]) => {
              const actor = userActor(scope.userId);
              const node = writer.view(LIVE).nodes.get(nodeId);
              if (node?.kind !== "mount" || node.purged) return;
              if (alias !== undefined && node.name !== alias)
                writer.rename(LIVE, actor, nodeId, alias);
              if (input.detach && !node.trashed) writer.delete(LIVE, actor, nodeId);
              if (input.restore && node.trashed) writer.restore(LIVE, actor, nodeId);
            },
          });
        }
        if (input.mode) await tx.update(spaceMounts).set({ mode: input.mode }).where(where);
        await access?.publish({ mountOriginId: scope.spaceId, mountTargetId: mount.targetSpaceId });
        await onSpaceChanged?.(space.id);
        return true;
      });
    },
  };
}

function defaultAlias(name: string): string {
  const alias =
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\p{Mark}/gu, "")
      .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
      .replace(/^-|-$/g, "") || "space";
  return settleAlias(alias);
}

function settleAlias(alias: string): string {
  return normalEntryName("folder", alias).toLowerCase() === PERSONAL_SPACE_ALIAS
    ? "me-space"
    : alias;
}
