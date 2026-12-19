import {
  classifyFiletype,
  filetypeForExtension,
  splitExtension,
} from "@meridian/contracts/protocol";
import { createDb } from "@meridian/database";
import { LIVE } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { createDrizzleLinkAheadRegistry } from "../server/domains/context/adapters/drizzle-link-ahead-registry.js";
import { createDrizzleTreeListStore } from "../server/domains/tree/adapters/drizzle-tree-list-store.js";
import { treeListById } from "../server/domains/tree/index.js";

type CandidateRow = {
  id: string;
  list_id: string;
  name: string;
  file_type: string;
};

type MiskindedCandidate = {
  id: string;
  listId: string;
  name: string;
  fileType: string;
  reason: "text-filetype" | "markdown-with-text-extension";
};

function classifyCandidate(row: CandidateRow): MiskindedCandidate | null {
  if (row.file_type === "text") {
    return {
      id: row.id,
      listId: row.list_id,
      name: row.name,
      fileType: row.file_type,
      reason: "text-filetype",
    };
  }
  if (row.file_type === "markdown") {
    const ext = splitExtension(row.name).extension.toLowerCase();
    const filetype = ext ? filetypeForExtension(ext) : null;
    const classified = filetype ? classifyFiletype(filetype) : null;
    if (classified?.kind === "tracked" && classified.schemaType === "code") {
      return {
        id: row.id,
        listId: row.list_id,
        name: row.name,
        fileType: row.file_type,
        reason: "markdown-with-text-extension",
      };
    }
  }
  return null;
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
    const rows = await db.execute<CandidateRow>(sql`
      SELECT tn.id::text AS id, tn.list_id::text AS list_id, tn.name AS name, tn.file_type AS file_type
      FROM tree_nodes tn
      JOIN tree_lists tl ON tl.id = tn.list_id
      JOIN projects p ON p.id = tl.project_id
      WHERE p.deleted_at IS NULL
        AND tn.kind = 'document'
        AND tn.trash_record IS NULL
        AND tn.file_type IN ('markdown', 'text')
      ORDER BY tn.list_id, tn.name, tn.id
    `);

    const candidates: MiskindedCandidate[] = [];
    for (const row of rows) {
      const candidate = classifyCandidate(row);
      if (candidate) candidates.push(candidate);
    }

    for (const item of candidates) {
      console.log(
        `${apply ? "trash" : "dry-run"} list=${item.listId} doc=${item.id} filetype=${item.fileType} reason=${item.reason} name=${JSON.stringify(item.name)}`,
      );
    }

    if (!apply) {
      console.log(
        `Dry run complete: ${candidates.length} document(s) would be sent to Trash. Re-run with --apply to execute.`,
      );
      return 0;
    }

    const byList = new Map<string, MiskindedCandidate[]>();
    for (const item of candidates) {
      const group = byList.get(item.listId) ?? [];
      group.push(item);
      byList.set(item.listId, group);
    }

    const store = createDrizzleTreeListStore({
      db,
      arrivals: createDrizzleLinkAheadRegistry(db, {}),
    });

    let trashed = 0;
    for (const [listId, group] of byList) {
      const list = await treeListById(db, listId);
      if (!list) {
        console.warn(`skip list=${listId}: tree list not found (${group.length} document(s))`);
        continue;
      }
      await store.submit({
        lists: [list],
        make: ([entry]) => {
          if (!entry) return;
          for (const item of group) {
            entry.writer.delete(LIVE, "system", item.id);
          }
        },
      });
      trashed += group.length;
    }

    console.log(`Trashed ${trashed} of ${candidates.length} document(s).`);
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
