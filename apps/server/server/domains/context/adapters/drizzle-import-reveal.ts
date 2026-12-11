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
                    : { ...base, kind: "document", filetype: node.filetype },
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
      const filePatches = nodes.flatMap((node) =>
        node.kind === "file" &&
        (node.hasPreview || node.imageDimensions || (node.hasPreview && node.previewDimensions))
          ? [
              {
                id: node.id,
                hasPreview: node.hasPreview,
                imageWidth: node.imageDimensions?.width ?? null,
                imageHeight: node.imageDimensions?.height ?? null,
                previewWidth: node.hasPreview ? (node.previewDimensions?.width ?? null) : null,
                previewHeight: node.hasPreview ? (node.previewDimensions?.height ?? null) : null,
              },
            ]
          : [],
      );
      for (let offset = 0; offset < filePatches.length; offset += BATCH) {
        const rows = filePatches
          .slice(offset, offset + BATCH)
          .map(
            (row) =>
              sql`(${row.id}::uuid, ${row.hasPreview}::boolean, ${row.imageWidth}::integer, ${row.imageHeight}::integer, ${row.previewWidth}::integer, ${row.previewHeight}::integer)`,
          );
        await tx.execute(sql`
          UPDATE documents AS d
          SET has_preview = v.has_preview,
              image_width = v.image_width,
              image_height = v.image_height,
              preview_width = v.preview_width,
              preview_height = v.preview_height
          FROM (VALUES ${sql.join(rows, sql`, `)}) AS v(id, has_preview, image_width, image_height, preview_width, preview_height)
          WHERE d.id = v.id`);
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
