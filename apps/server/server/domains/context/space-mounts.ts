import { randomUUID } from "node:crypto";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts";
import type { AttachSpaceMountInput, UpdateSpaceMountInput } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { spaceMounts } from "@meridian/database/schema";
import { LIVE, ROOT, userActor } from "@meridian/project-tree";
import { and, eq } from "drizzle-orm";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../shared/drizzle-transaction.js";
import { isUuid } from "../../shared/uuid.js";
import { accessibleSpace, activeSpaceMounts, type TreeListStore } from "../tree/index.js";

type Scope = { spaceId: string; userId: string };

export function createSpaceMounts(db: Database, tree: Pick<TreeListStore, "submit">) {
  function change<T>(scope: Scope, projects: string[], operation: () => Promise<T>) {
    return runInDrizzleTransaction(
      db,
      { label: "space.mount", writeKeys: { projects: [scope.spaceId, ...projects] } },
      operation,
    );
  }

  return {
    list: ({ spaceId, userId }: Scope) => activeSpaceMounts(db, spaceId, userId),
    async attach(scope: Scope, input: AttachSpaceMountInput) {
      if (!isUuid(input.targetSpaceId) || input.targetSpaceId === scope.spaceId) return null;
      return change(scope, [input.targetSpaceId], async () => {
        const [space, target] = await Promise.all([
          accessibleSpace(db, scope.userId, scope.spaceId, "edit"),
          accessibleSpace(db, scope.userId, input.targetSpaceId),
        ]);
        if (!space || !target) return null;
        const { result: nodeId } = await tree.submit({
          lists: [{ kind: "project", projectId: scope.spaceId }],
          make: ([{ writer }]) =>
            writer.create(LIVE, userActor(scope.userId), {
              node: randomUUID(),
              parent: ROOT,
              name: input.alias ?? defaultAlias(target.name),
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
        return { nodeId };
      });
    },
    async update(scope: Scope, nodeId: string, input: UpdateSpaceMountInput & { detach?: true }) {
      if (!isUuid(nodeId)) return false;
      return change(scope, [], async () => {
        const tx = currentDrizzleDb(db);
        const where = and(
          eq(spaceMounts.nodeId, nodeId as DocumentId),
          eq(spaceMounts.spaceId, scope.spaceId as ProjectId),
        );
        const [space, [mount]] = await Promise.all([
          accessibleSpace(db, scope.userId, scope.spaceId, "edit"),
          tx.select({ nodeId: spaceMounts.nodeId }).from(spaceMounts).where(where),
        ]);
        if (!space || !mount) return false;
        if (input.alias !== undefined || input.detach || input.restore) {
          await tree.submit({
            lists: [{ kind: "project", projectId: scope.spaceId }],
            make: ([{ writer }]) => {
              const actor = userActor(scope.userId);
              const node = writer.view(LIVE).nodes.get(nodeId);
              if (node?.kind !== "mount" || node.purged) return;
              if (input.alias !== undefined && node.name !== input.alias)
                writer.rename(LIVE, actor, nodeId, input.alias);
              if (input.detach && !node.trashed) writer.delete(LIVE, actor, nodeId);
              if (input.restore && node.trashed) writer.restore(LIVE, actor, nodeId);
            },
          });
        }
        if (input.mode) await tx.update(spaceMounts).set({ mode: input.mode }).where(where);
        return true;
      });
    },
  };
}

function defaultAlias(name: string): string {
  return (
    name
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\p{Mark}/gu, "")
      .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
      .replace(/^-|-$/g, "") || "space"
  );
}
