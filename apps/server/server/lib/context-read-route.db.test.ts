import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { projects, users } from "@meridian/database/schema";
import { describe, expect, it } from "vitest";
import {
  createDrizzleLinkAheadRegistry,
  createDrizzleProjectContextAvailability,
  createSpaceMounts,
} from "../domains/context/index.js";
import { createProjectRepositoryForTest } from "../domains/projects/test-support/project-repository.js";
import { createDrizzleTreeListStore } from "../domains/tree/adapters/drizzle-tree-list-store.js";
import { createTreeReader, listIdOf } from "../domains/tree/index.js";
import { deleteDrizzleRows, useRollbackTestDatabase } from "../test-support/drizzle-reset.js";
import { drizzleFileAccess } from "../test-support/file-grants.js";
import { treeSeeder } from "../test-support/tree-seed.js";
import { handleContextReadRequest } from "./context-read-route.js";

const DATABASE_URL = process.env.DATABASE_URL;
const RUN =
  (process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true") && DATABASE_URL;

if (!RUN) {
  describe.skip("context read route mounts (postgres)", () => {});
} else {
  describe("context read route mounts (postgres)", () => {
    const WRITER = "00000000-0000-4000-8000-000000000c01";
    const BOOK = "00000000-0000-4000-8000-000000000c11";
    const BIBLE = "00000000-0000-4000-8000-000000000c12";
    const UNMOUNTED = "00000000-0000-4000-8000-000000000c13";
    const MOUNTED_VISIBLE = "00000000-0000-4000-8000-000000000c21";
    const MOUNTED_HIDDEN = "00000000-0000-4000-8000-000000000c22";
    const UNMOUNTED_DOC = "00000000-0000-4000-8000-000000000c23";

    const database = useRollbackTestDatabase(DATABASE_URL, {
      prepareSuite: (db) => deleteDrizzleRows(db, [users]),
    });

    it("reads a mounted document and refuses a top-level .meridian/ path in a mount", async () => {
      const db = database.current;
      await db.insert(users).values([conformanceUserValues(WRITER, "context-read-writer")]);
      await db.insert(projects).values([
        { id: BOOK, userId: WRITER, name: "Book" },
        { id: BIBLE, userId: WRITER, name: "World Bible" },
        { id: UNMOUNTED, userId: WRITER, name: "Unmounted" },
      ]);

      const [bibleSource, unmountedSource] = await Promise.all([
        listIdOf(db, { kind: "project", projectId: BIBLE }),
        listIdOf(db, { kind: "project", projectId: UNMOUNTED }),
      ]);
      const seeder = treeSeeder(db);
      await seeder.document(bibleSource as string, "chars/ana.md", { id: MOUNTED_VISIBLE });
      await seeder.document(bibleSource as string, ".meridian/internal.md", { id: MOUNTED_HIDDEN });
      await seeder.document(unmountedSource as string, "notes.md", { id: UNMOUNTED_DOC });

      const tree = createDrizzleTreeListStore({
        db,
        arrivals: createDrizzleLinkAheadRegistry(db, {}),
      });
      const mounts = createSpaceMounts(db, tree);
      const attached = await mounts.attach(
        { spaceId: BOOK, userId: WRITER },
        { targetSpaceId: BIBLE, alias: "bible", mode: "read" },
      );
      expect(attached).not.toBeNull();

      const read = (documentId: string) =>
        handleContextReadRequest(
          {
            fileAccess: drizzleFileAccess(db),
            projectRepo: createProjectRepositoryForTest({ db }),
            availability: createDrizzleProjectContextAvailability(db),
            liveDocuments: createTreeReader(db),
            chatUploads: {
              byDocumentId: async () => null,
            },
            documentSync: {
              readAsMarkdown: async (id) => ({ ok: true as const, value: `body:${id}` }),
            },
            links: {
              within: async (_scope, fn) => fn(),
            },
            objectStore: {
              getSignedUrl: async () => ({ ok: false as const, error: { code: "not_found" } }),
            } as never,
            eventSink: { emit() {} } as never,
          },
          { projectId: BOOK, userId: WRITER, documentId },
        );

      await expect(read(MOUNTED_VISIBLE)).resolves.toMatchObject({
        kind: "tracked",
        content: `body:${MOUNTED_VISIBLE}`,
      });
      await expect(read(MOUNTED_HIDDEN)).rejects.toMatchObject({ statusCode: 404 });
      await expect(read(UNMOUNTED_DOC)).rejects.toMatchObject({ statusCode: 404 });
    });
  });
}
