import { importAreaPath } from "@meridian/contracts";
import { childAtSegment } from "@meridian/contracts/protocol";
import type { ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { type CreateInput, childrenOf, LIVE, ROOT, SYSTEM_ACTOR } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { currentDrizzleDb } from "../../../shared/drizzle-transaction.js";
import type { AheadRegistration, LinkAheadRegistry, TreeListStore } from "../../tree/index.js";
import type { ContextImportReveal, ImportRevealNode } from "../ports/context-import-reveal.js";

const BATCH = 500;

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

      await deps.tree.submit({
        lists: [{ kind: "project", projectId }],
        make: ([{ writer }]) => {
          const inputs: CreateInput[] = [];
          // Preserve the plan’s sibling arrival order so predicted segments match replay.
          const place = (kids: ImportRevealNode[], parent: string) => {
            for (const node of kids) {
              const base = { node: node.id, name: node.name, parent };
              inputs.push(
                node.kind === "folder"
                  ? { ...base, kind: "folder" }
                  : node.kind === "file"
                    ? { ...base, kind: "file", blob: node.blob }
                    : {
                        ...base,
                        kind: "document",
                        filetype: node.filetype,
                        ...(node.aliases.length > 0 ? { aliases: node.aliases } : {}),
                      },
              );
              if (node.kind === "folder") place(inside.get(node.id) ?? [], node.id);
            }
          };
          for (const [key, kids] of tops) {
            const [area, parentId] = JSON.parse(key) as [ImportRevealNode["area"], string | null];
            let parent = parentId ?? ROOT;
            if (!parentId)
              for (const name of importAreaPath(area).split("/").filter(Boolean)) {
                const folder = childAtSegment(
                  childrenOf(writer.view(LIVE), parent),
                  name,
                  "folder",
                );
                parent =
                  folder?.id ??
                  writer.create(LIVE, SYSTEM_ACTOR, { kind: "folder", name, parent }).node;
              }
            place(kids, parent);
          }
          writer.createAll(LIVE, SYSTEM_ACTOR, inputs);
        },
      });

      const tx = currentDrizzleDb(deps.db);
      const previewIds = nodes.flatMap((node) =>
        node.kind === "file" && node.hasPreview ? [node.id] : [],
      );
      for (let offset = 0; offset < previewIds.length; offset += BATCH) {
        const ids = previewIds.slice(offset, offset + BATCH).map((id) => sql`${id}::uuid`);
        await tx.execute(sql`
          UPDATE documents SET has_preview = true
          WHERE id IN (${sql.join(ids, sql`, `)})`);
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
