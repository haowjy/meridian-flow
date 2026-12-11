import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { projects, users } from "@meridian/database/schema";
import { mdxCodec } from "@meridian/markup";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { describe, expect, it } from "vitest";
import { createProjectRepositoryForTest } from "../domains/projects/test-support/project-repository.js";
import { createTreeReader, listIdOf } from "../domains/tree/index.js";
import { accountUserSource } from "../test-support/draft-tree-seeds.js";
import { deleteDrizzleRows, useRollbackTestDatabase } from "../test-support/drizzle-reset.js";
import { drizzleFileAccess } from "../test-support/file-grants.js";
import { treeSeeder } from "../test-support/tree-seed.js";
import { readDocumentPropertiesForRoute } from "./document-properties-route.js";

const codec = mdxCodec({ schema: buildDocumentSchema() });

const DATABASE_URL = process.env.DATABASE_URL;
const RUN =
  (process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true") && DATABASE_URL;

if (!RUN) {
  describe.skip("document properties route (postgres)", () => {});
} else {
  describe("document properties route (postgres)", () => {
    const WRITER = "00000000-0000-4000-8000-000000000b01";
    const STRANGER = "00000000-0000-4000-8000-000000000b02";
    const BOOK = "00000000-0000-4000-8000-000000000b11";
    const OTHER_BOOK = "00000000-0000-4000-8000-000000000b12";
    const STRANGER_BOOK = "00000000-0000-4000-8000-000000000b14";
    const BOOK_DOC = "00000000-0000-4000-8000-000000000b21";
    const USER_DOC = "00000000-0000-4000-8000-000000000b22";
    const STRANGER_DOC = "00000000-0000-4000-8000-000000000b23";
    const PLAIN_DOC = "00000000-0000-4000-8000-000000000b24";
    const database = useRollbackTestDatabase(DATABASE_URL, {
      prepareSuite: (db) => deleteDrizzleRows(db, [users]),
    });

    async function seed() {
      const db = database.current;
      await db
        .insert(users)
        .values([
          conformanceUserValues(WRITER, "properties-writer"),
          conformanceUserValues(STRANGER, "properties-stranger"),
        ]);
      await db.insert(projects).values([
        { id: BOOK, userId: WRITER, name: "Book" },
        { id: OTHER_BOOK, userId: WRITER, name: "Other" },
        { id: STRANGER_BOOK, userId: STRANGER, name: "Theirs" },
      ]);
      const sourceIds = await Promise.all([
        listIdOf(db, { kind: "project", projectId: BOOK }),
        accountUserSource(db, WRITER),
        listIdOf(db, { kind: "project", projectId: STRANGER_BOOK }),
      ]);
      const markdownWithProperties = "---\naliases: [Gate]\ntags: [a, b]\n---\n\nBody\n";
      const bodies = new Map<string, string>([
        [BOOK_DOC, markdownWithProperties],
        [USER_DOC, markdownWithProperties],
        [STRANGER_DOC, markdownWithProperties],
        [PLAIN_DOC, "Body without properties\n"],
      ]);
      const seeder = treeSeeder(db);
      for (const [index, id] of [BOOK_DOC, USER_DOC, STRANGER_DOC].entries())
        await seeder.document(sourceIds[index] as string, `doc-${index}`, { id });
      await seeder.document(sourceIds[0] as string, "plain", { id: PLAIN_DOC });
      return {
        read: (input: { userId: string; projectId: string; documentId: string }) =>
          readDocumentPropertiesForRoute(
            {
              fileAccess: drizzleFileAccess(db),
              projectRepo: createProjectRepositoryForTest({ db }),
              liveDocuments: createTreeReader(db),
              documentSync: {
                readMarkdownRoom: async (room, fn) => {
                  const blocks = codec.parse(bodies.get(room.documentId) ?? "").blocks;
                  return fn({
                    project: () => blocks.map((node) => ({ node })),
                  } as never);
                },
              },
            },
            input,
          ),
      };
    }

    it("serves a document of the project being viewed", async () => {
      const { read } = await seed();
      const result = await read({ userId: WRITER, projectId: BOOK, documentId: BOOK_DOC });
      expect(result.entries.map((entry) => entry.key)).toEqual(["aliases", "tags"]);
    });

    it("serves the writer's home-folder file from any of their projects", async () => {
      const { read } = await seed();
      const result = await read({ userId: WRITER, projectId: BOOK, documentId: USER_DOC });
      expect(result.aliases).toEqual(["Gate"]);
    });

    it("serves another project of the writer's, as reading its content would", async () => {
      const { read } = await seed();
      await expect(
        read({ userId: WRITER, projectId: OTHER_BOOK, documentId: BOOK_DOC }),
      ).resolves.toMatchObject({ unreadable: false });
    });

    it("refuses another account's document, even from the writer's own project", async () => {
      const { read } = await seed();
      await expect(
        read({ userId: WRITER, projectId: BOOK, documentId: STRANGER_DOC }),
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it("refuses another account's project and its own documents", async () => {
      const { read } = await seed();
      await expect(
        read({ userId: STRANGER, projectId: BOOK, documentId: BOOK_DOC }),
      ).rejects.toMatchObject({ statusCode: 404 });
      await expect(
        read({ userId: STRANGER, projectId: STRANGER_BOOK, documentId: BOOK_DOC }),
      ).rejects.toMatchObject({ statusCode: 404 });
    });

    it("answers 404 for a document with no properties", async () => {
      const { read } = await seed();
      await expect(
        read({ userId: WRITER, projectId: BOOK, documentId: PLAIN_DOC }),
      ).rejects.toMatchObject({ statusCode: 404 });
      await expect(
        read({
          userId: WRITER,
          projectId: BOOK,
          documentId: "00000000-0000-4000-8000-0000000000ff",
        }),
      ).rejects.toMatchObject({ statusCode: 404 });
    });
  });
}
