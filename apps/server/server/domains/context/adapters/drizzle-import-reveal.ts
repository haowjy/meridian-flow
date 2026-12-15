import { importAreaPath, ORIGINALS_ROOT } from "@meridian/contracts";
import { childAtSegment } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { documentOriginals } from "@meridian/database/schema";
import { type CreateInput, childrenOf, LIVE, ROOT, SYSTEM_ACTOR } from "@meridian/project-tree";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { AheadRegistration, LinkAheadRegistry, TreeListStore } from "../../tree/index.js";
import type { ContextImportReveal, ImportRevealNode } from "../ports/context-import-reveal.js";

export function createDrizzleContextImportReveal(deps: {
  db: Database;
  tree: Pick<TreeListStore, "submit">;
  ahead: Pick<LinkAheadRegistry, "register">;
}): ContextImportReveal {
  return {
    async reveal({ projectId, nodes }) {
      const planned = new Map(nodes.map((node) => [node.id, node]));
      const inside = new Map<string, ImportRevealNode[]>();
      const tops = new Map<string, ImportRevealNode[]>();
      for (const node of nodes) {
        const folder = node.parentId !== null && planned.get(node.parentId)?.kind === "folder";
        const group = folder
          ? inside.get(node.parentId as string)
          : tops.get(JSON.stringify([node.area, node.parentId]));
        if (group) group.push(node);
        else if (folder) inside.set(node.parentId as string, [node]);
        else tops.set(JSON.stringify([node.area, node.parentId]), [node]);
      }

      const originalNodes = nodes.flatMap((node) =>
        node.kind === "document" && node.original
          ? [{ documentId: node.id as DocumentId, original: node.original }]
          : [],
      );

      await deps.tree.submit({
        lists: [{ kind: "project", projectId }],
        make: ([{ writer }]) => {
          const inputs: CreateInput[] = [];
          const ensurePath = (path: string) => {
            let parent = ROOT;
            for (const name of path.split("/").filter(Boolean)) {
              const folder = childAtSegment(childrenOf(writer.view(LIVE), parent), name, "folder");
              parent =
                folder?.id ??
                writer.create(LIVE, SYSTEM_ACTOR, { kind: "folder", name, parent }).node;
            }
            return parent;
          };
          // Preserve the plan’s sibling arrival order so predicted segments match replay.
          const place = (kids: ImportRevealNode[], parent: string) => {
            for (const node of kids) {
              const base = { node: node.id, name: node.name, parent };
              inputs.push(
                node.kind === "folder"
                  ? { ...base, kind: "folder" }
                  : node.kind === "file"
                    ? { ...base, kind: "file", blob: node.blob }
                    : { ...base, kind: "document", filetype: node.filetype },
              );
              if (node.kind === "folder") place(inside.get(node.id) ?? [], node.id);
            }
          };
          for (const [key, kids] of tops) {
            const [area, parentId] = JSON.parse(key) as [ImportRevealNode["area"], string | null];
            const parent = parentId ?? ensurePath(importAreaPath(area));
            place(kids, parent);
          }
          if (originalNodes.length > 0) {
            const originalsParent = ensurePath(ORIGINALS_ROOT);
            const seenOriginals = new Set<string>();
            for (const { original } of originalNodes) {
              if (seenOriginals.has(original.id)) continue;
              seenOriginals.add(original.id);
              inputs.push({
                node: original.id,
                kind: "file",
                name: original.filename,
                parent: originalsParent,
                blob: {
                  storageKey: original.storageUrl,
                  mime: original.mimeType,
                  size: original.sizeBytes,
                },
              });
            }
          }
          writer.createAll(LIVE, SYSTEM_ACTOR, inputs);
        },
      });

      if (originalNodes.length > 0) {
        await currentDrizzleDb(deps.db)
          .insert(documentOriginals)
          .values(
            originalNodes.map(({ documentId, original }) => ({
              documentId,
              originalDocumentId: original.id as DocumentId,
            })),
          )
          .onConflictDoNothing();
      }

      const registrations: AheadRegistration[] = nodes.flatMap((node) =>
        node.kind === "document"
          ? node.aheadMints.map((mint) => ({
              aheadId: mint.ref.slice("ahead:".length),
              holderProjectId: mint.holderProjectId as ProjectId,
              address: mint.address,
            }))
          : [],
      );
      await deps.ahead.register(registrations);
    },
  };
}
