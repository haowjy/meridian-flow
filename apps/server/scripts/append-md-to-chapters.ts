import { hasMarkdownExtension, proseName } from "@meridian/contracts/protocol";
import { createDb } from "@meridian/database";
import { LIVE, ROOT, type TreeProjection, type View } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { createDrizzleLinkAheadRegistry } from "../server/domains/context/adapters/drizzle-link-ahead-registry.js";
import { createDrizzleTreeListStore } from "../server/domains/tree/adapters/drizzle-tree-list-store.js";
import { type TreeList, treeListById } from "../server/domains/tree/index.js";
import type { ListWriter } from "../server/domains/tree/ports/tree-list-store.js";

// Gives every chapter stored without `.md` its `.md`, in Live and in pending drafts. Run after
// the server that stores names as written is fully deployed, then once more: it is idempotent.
// A dry run by default; `--apply` writes. Trashed chapters are left alone, since a rename lifts a
// node out of Trash in replay.

type Rename = { view: View; node: string; from: string; to: string };

function standing(projection: TreeProjection, id: string): boolean {
  for (let node = projection.nodes.get(id); node; node = projection.nodes.get(node.parent)) {
    if (node.trashed || node.purged) return false;
    if (node.parent === ROOT) return true;
  }
  return false;
}

function chaptersWithoutMd(projection: TreeProjection) {
  return [...projection.nodes.values()].filter(
    (node) =>
      node.kind === "document" &&
      node.filetype === "markdown" &&
      !hasMarkdownExtension(node.name) &&
      standing(projection, node.id),
  );
}

function renamesIn(entry: ListWriter, drafts: readonly string[]): Rename[] {
  const live = entry.writer.view(LIVE);
  const renames: Rename[] = chaptersWithoutMd(live).map((node) => ({
    view: LIVE,
    node: node.id,
    from: node.name,
    to: proseName(node.name),
  }));
  const liveRenamed = new Set(renames.map((item) => item.node));
  for (const draft of drafts) {
    const view: View = { draft };
    // A draft that only inherits a standing Live rename follows Live; a drafted name, a chapter
    // restored in the draft from Live's Trash, or a draft-only chapter gets its own rename so
    // Apply doesn't bring back a name without `.md`.
    for (const node of chaptersWithoutMd(entry.writer.view(view))) {
      if (liveRenamed.has(node.id) && live.nodes.get(node.id)?.name === node.name) continue;
      renames.push({ view, node: node.id, from: node.name, to: proseName(node.name) });
    }
  }
  return renames;
}

function projectOf(list: TreeList): string | null {
  return "projectId" in list ? list.projectId : null;
}

async function main(): Promise<number> {
  const apply = process.argv.includes("--apply");
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    console.error("Set DATABASE_URL to the target database.");
    return 2;
  }

  const db = createDb(databaseUrl);
  try {
    const store = createDrizzleTreeListStore({
      db,
      arrivals: createDrizzleLinkAheadRegistry(db, {}),
    });
    const listIds = await db.execute<{ id: string }>(sql`
      SELECT tl.id::text AS id FROM tree_lists tl
      LEFT JOIN projects p ON p.id = tl.project_id
      WHERE p.deleted_at IS NULL
      ORDER BY tl.id`);

    let renamed = 0;
    let twins = 0;
    for (const { id: listId } of listIds) {
      const list = await treeListById(db, listId);
      if (!list) continue;
      const projectId = projectOf(list);
      const drafts = projectId
        ? (
            await db.execute<{ id: string }>(sql`
              SELECT id FROM drafts WHERE project_id = ${projectId}::uuid AND deleted_at IS NULL
              ORDER BY id`)
          ).map((row) => row.id)
        : [];
      const planned = await store.read({
        lists: [list],
        view: ([entry]) => (entry ? renamesIn(entry, drafts) : []),
      });
      if (planned.length === 0) continue;
      const landed = apply
        ? (
            await store.submit({
              lists: [list],
              make: ([entry]) => {
                if (!entry) return [];
                const renames = renamesIn(entry, drafts);
                for (const item of renames)
                  entry.writer.rename(item.view, "system", item.node, item.to);
                return renames.map((item) => ({
                  ...item,
                  suffix: entry.writer.view(item.view).nodes.get(item.node)?.suffix,
                }));
              },
            })
          ).result
        : planned;
      for (const item of landed) {
        const suffix = "suffix" in item ? item.suffix : undefined;
        const view = item.view.draft === null ? "live" : `draft=${item.view.draft}`;
        console.log(
          `${apply ? "rename" : "dry-run"} list=${listId} ${view} doc=${item.node} ${JSON.stringify(item.from)} -> ${JSON.stringify(item.to)}${suffix ? ` twin=~${suffix}` : ""}`,
        );
        if (suffix) twins += 1;
      }
      renamed += landed.length;
    }

    console.log(
      apply
        ? `Renamed ${renamed} chapter(s); ${twins} became twins.`
        : `Dry run complete: ${renamed} chapter(s) would get .md. Re-run with --apply to execute.`,
    );
    return 0;
  } finally {
    await db.close();
  }
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  },
);
