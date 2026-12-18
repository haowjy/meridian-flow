import { randomUUID } from "node:crypto";
import { sourceAddress } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { documentSuccessions, projects, treeNodes } from "@meridian/database/schema";
import { childrenOf, LIVE, ROOT, SYSTEM_ACTOR } from "@meridian/project-tree";
import { and, eq, isNull, sql } from "drizzle-orm";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../collab/index.js";
import type { TreeListStore } from "../tree/index.js";

const AGENTS_MD_NAME = "AGENTS.md";

/**
 * Replaces every live Space-root `AGENTS.md` stored as a legacy `source` (code) document with an
 * ordinary `markdown` document at the same path and sibling position, trashing the legacy node and
 * recording a `document_successions` edge so existing links keep resolving.
 */
export async function convertLegacySourceAgentsMd(deps: {
  db: Database;
  tree: Pick<TreeListStore, "submit">;
  documentSync: Pick<
    CollabDomain,
    "readAsMarkdown" | "bindMarkdown" | "encodeSeed" | "installSeeds" | "refreshDocumentProjection"
  >;
}): Promise<number> {
  const candidates = await deps.db
    .select({
      id: treeNodes.id,
      projectId: projects.id,
    })
    .from(treeNodes)
    .innerJoin(projects, eq(projects.treeListId, treeNodes.listId))
    .where(
      and(
        isNull(treeNodes.parentId),
        eq(treeNodes.kind, "document"),
        eq(treeNodes.name, AGENTS_MD_NAME),
        eq(treeNodes.fileType, "source"),
        isNull(treeNodes.trashRecord),
      ),
    );
  if (candidates.length === 0) return 0;

  let converted = 0;
  for (const { id: oldId, projectId } of candidates) {
    const newId = randomUUID() as DocumentId;
    const didConvert = await runInDrizzleTransaction(
      deps.db,
      {
        label: "context.convert-legacy-agents-md",
        writeKeys: { projects: [projectId] },
      },
      async () => {
        const [current] = await currentDrizzleDb(deps.db)
          .select({ id: treeNodes.id })
          .from(treeNodes)
          .where(
            and(
              eq(treeNodes.id, oldId),
              isNull(treeNodes.parentId),
              eq(treeNodes.kind, "document"),
              eq(treeNodes.name, AGENTS_MD_NAME),
              eq(treeNodes.fileType, "source"),
              isNull(treeNodes.trashRecord),
            ),
          );
        if (!current) return false;

        const read = await deps.documentSync.readAsMarkdown(oldId);
        if (!read.ok) return false;
        const text = read.value;

        const state =
          text.length > 0
            ? deps.documentSync.encodeSeed(
                await deps.documentSync.bindMarkdown({
                  holder: {
                    uri: sourceAddress("space", AGENTS_MD_NAME).normalized,
                    projectId,
                    filetype: "markdown",
                  },
                  markdown: text,
                  keepWrittenDestinations: true,
                }),
                { type: "system" },
              )
            : null;

        await deps.tree.submit({
          lists: [{ kind: "project", projectId }],
          make: ([{ writer }]) => {
            const siblings = childrenOf(writer.view(LIVE), ROOT);
            const oldIndex = siblings.findIndex((node) => node.id === oldId);
            writer.delete(LIVE, SYSTEM_ACTOR, oldId);
            writer.create(LIVE, SYSTEM_ACTOR, {
              kind: "document",
              node: newId,
              name: AGENTS_MD_NAME,
              parent: ROOT,
              filetype: "markdown",
              ...(oldIndex >= 0 ? { index: oldIndex } : {}),
            });
          },
        });

        if (state !== null) {
          await deps.documentSync.installSeeds([{ documentId: newId, state }]);
        }

        await currentDrizzleDb(deps.db)
          .insert(documentSuccessions)
          .values({ oldDocumentId: oldId, newDocumentId: newId })
          .onConflictDoUpdate({
            target: documentSuccessions.oldDocumentId,
            set: { newDocumentId: sql`excluded.new_document_id`, createdAt: sql`now()` },
          });

        return true;
      },
    );

    if (didConvert) {
      await deps.documentSync.refreshDocumentProjection({ documentId: newId });
      converted += 1;
    }
  }

  return converted;
}
