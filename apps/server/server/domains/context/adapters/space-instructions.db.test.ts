import type { DocumentId, DraftId, ProjectId, UserId, WorkId } from "@meridian/contracts";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { draftTreeNodes, projects, treeNodeIds, treeNodes, users } from "@meridian/database/schema";
import { LIVE, ROOT, SYSTEM_ACTOR } from "@meridian/project-tree";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { deleteDrizzleRows, useRollbackTestDatabase } from "../../../test-support/drizzle-reset.js";
import { requireTreeList, treeSeeder } from "../../../test-support/tree-seed.js";
import { insertWorks } from "../../../test-support/work-rows.js";
import { createDrizzleTreeListStore } from "../../tree/adapters/drizzle-tree-list-store.js";
import { createDrizzleLinkAheadRegistry } from "./drizzle-link-ahead-registry.js";
import { createSpaceInstructionsReader } from "./space-instructions.js";

const RUN_DB_TESTS = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;

if (!RUN_DB_TESTS || !DATABASE_URL) {
  describe.skip("space instructions reader (postgres)", () => {});
} else {
  describe("space instructions reader (postgres)", () => {
    const userId = "00000000-0000-4000-8000-000000000f00" as UserId;
    const spaceId = "00000000-0000-4000-8000-000000000f01" as ProjectId;
    const attachedSpaceId = "00000000-0000-4000-8000-000000000f02" as ProjectId;
    const personalSpaceId = "00000000-0000-4000-8000-000000000f03" as ProjectId;
    const spaceListId = "00000000-0000-4000-8000-000000000f11" as DocumentId;
    const attachedListId = "00000000-0000-4000-8000-000000000f12" as DocumentId;
    const personalListId = "00000000-0000-4000-8000-000000000f13" as DocumentId;
    const workId = "00000000-0000-4000-8000-000000000f19" as WorkId;
    const draftId = "draft0000001" as DraftId;

    const bodies = new Map<string, string>();
    const database = useRollbackTestDatabase(DATABASE_URL, {
      prepareSuite: (db) => deleteDrizzleRows(db, [users]),
    });

    const reader = () =>
      createSpaceInstructionsReader({
        db: database.current,
        documentSync: {
          readLiveBlocks: async (docId) => {
            const text = bodies.get(docId);
            if (text === undefined) return { ok: false, error: { code: "not_found" } } as never;
            return { ok: true, value: [{ id: "b1", body: text, gap: "" }] } as never;
          },
        },
      });

    async function createAgentsMd(listId: DocumentId, parentId: string | null, body: string) {
      const db = database.current;
      const store = createDrizzleTreeListStore({
        db,
        arrivals: createDrizzleLinkAheadRegistry(db, {}),
      });
      const { result } = await store.submit({
        lists: [await requireTreeList(db, listId)],
        make: ([{ writer }]) =>
          writer.create(LIVE, SYSTEM_ACTOR, {
            kind: "document",
            name: "AGENTS.md",
            filetype: "markdown",
            parent: parentId ?? ROOT,
          }).node as DocumentId,
      });
      bodies.set(result, body);
      return result;
    }

    beforeEach(async () => {
      bodies.clear();
      const db = database.current;
      await db.insert(users).values(conformanceUserValues(userId, "space-instr"));
      await db.insert(projects).values([
        { id: spaceId, userId, name: "Serial", treeListId: spaceListId },
        { id: attachedSpaceId, userId, name: "World", treeListId: attachedListId },
        { id: personalSpaceId, userId, name: "Personal", treeListId: personalListId },
      ]);
    });

    it("readRoot ignores prose doc titled AGENTS and loads exact AGENTS.md", async () => {
      const db = database.current;
      const seed = treeSeeder(db);
      const proseAgents = await seed.document(spaceListId, "AGENTS");
      bodies.set(proseAgents, "Not instructions");

      expect(await reader().readRoot({ spaceId })).toEqual([]);

      const realAgents = await createAgentsMd(spaceListId, null, "Space root rule");
      const loaded = await reader().readRoot({ spaceId });
      expect(loaded).toEqual([
        { documentId: realAgents, address: "AGENTS.md", content: "Space root rule" },
      ]);
    });

    it("walks ancestor folders outermost-first, handles draft rename & draft-only subfolder, and enforces self-touch", async () => {
      const db = database.current;
      const seed = treeSeeder(db);
      await createAgentsMd(spaceListId, null, "Root rule");
      const chaptersId = await seed.folder(spaceListId, "chapters");
      const chaptersAgents = await createAgentsMd(spaceListId, chaptersId, "Chapters rule");
      const arc2Id = await seed.folder(spaceListId, "chapters/arc2");
      const arc2Agents = await createAgentsMd(spaceListId, arc2Id, "Arc 2 rule");
      const ch1Id = (await seed.document(spaceListId, "chapters/arc2/ch1")) as DocumentId;

      // 1. Outermost-first order, excluding depth-0 own Space root AGENTS.md
      const first = await reader().readForTargets({
        spaceId,
        userId,
        targets: [{ documentId: ch1Id, uri: "chapters/arc2/ch1" }],
        alreadyShown: async () => new Set(),
      });
      expect(first.instructions.map((i) => i.address)).toEqual([
        "chapters/AGENTS.md",
        "chapters/arc2/AGENTS.md",
      ]);
      expect(first.seenIds).toEqual([chaptersAgents, arc2Agents]);

      // 2. Self-touch on arc2/AGENTS.md: loads ancestor chapters/AGENTS.md, never echoes itself,
      //    records self in seenIds only when marksSelfShown is true
      const selfRead = await reader().readForTargets({
        spaceId,
        userId,
        targets: [{ documentId: arc2Agents, uri: "chapters/arc2/AGENTS.md", marksSelfShown: true }],
        alreadyShown: async () => new Set(),
      });
      expect(selfRead.instructions.map((i) => i.address)).toEqual(["chapters/AGENTS.md"]);
      expect(selfRead.seenIds).toEqual([chaptersAgents, arc2Agents]);

      const selfEdit = await reader().readForTargets({
        spaceId,
        userId,
        targets: [
          { documentId: arc2Agents, uri: "chapters/arc2/AGENTS.md", marksSelfShown: false },
        ],
        alreadyShown: async () => new Set(),
      });
      expect(selfEdit.instructions.map((i) => i.address)).toEqual(["chapters/AGENTS.md"]);
      expect(selfEdit.seenIds).toEqual([chaptersAgents]);

      // 3. Draft folder rename (chapters -> book) + draft-only subfolder (book/new-arc/ch2)
      await insertWorks(db, [
        {
          id: workId,
          projectId: spaceId,
          createdByUserId: userId,
          name: "Draft work",
          handle: "w1",
          draftId,
        },
      ]);
      const [chaptersRow] = await db
        .select()
        .from(treeNodes)
        .where(eq(treeNodes.id, chaptersId as DocumentId));
      const draftSubfolderId = "00000000-0000-4000-8000-000000000f31" as DocumentId;
      const draftDocId = "00000000-0000-4000-8000-000000000f32" as DocumentId;
      await db.insert(treeNodeIds).values([
        { id: draftSubfolderId, listId: spaceListId },
        { id: draftDocId, listId: spaceListId },
      ]);
      await db.insert(draftTreeNodes).values([
        {
          draftId,
          id: chaptersId as DocumentId,
          listId: spaceListId,
          kind: "folder",
          parentId: null,
          name: "book",
          suffix: null,
          extension: "",
          fileType: null,
          kindInTree: "normal",
          rank: chaptersRow?.rank ?? "a",
          deleted: false,
          existsOnlyInDraft: false,
          changed: true,
        },
        {
          draftId,
          id: draftSubfolderId,
          listId: spaceListId,
          kind: "folder",
          parentId: chaptersId as DocumentId,
          name: "new-arc",
          suffix: null,
          extension: "",
          fileType: null,
          kindInTree: "normal",
          rank: "a",
          deleted: false,
          existsOnlyInDraft: true,
          changed: true,
        },
        {
          draftId,
          id: draftDocId,
          listId: spaceListId,
          kind: "document",
          parentId: draftSubfolderId,
          name: "ch2",
          suffix: null,
          extension: "",
          fileType: "markdown",
          kindInTree: "normal",
          rank: "a",
          deleted: false,
          existsOnlyInDraft: true,
          changed: true,
        },
      ]);

      const inDraft = await reader().readForTargets({
        spaceId,
        userId,
        draftId,
        targets: [{ documentId: draftDocId, uri: "book/new-arc/ch2" }],
        alreadyShown: async () => new Set(),
      });
      expect(inDraft.instructions).toEqual([
        { documentId: chaptersAgents, address: "book/AGENTS.md", content: "Chapters rule" },
      ]);
    });

    it("loads attached Space root AGENTS.md on access while excluding ~/spaces/me/ root", async () => {
      const db = database.current;
      const seed = treeSeeder(db);
      await createAgentsMd(attachedListId, null, "World root rule");
      const factionsId = await seed.folder(attachedListId, "factions");
      await createAgentsMd(attachedListId, factionsId, "Factions rule");
      const empireId = (await seed.document(attachedListId, "factions/empire")) as DocumentId;

      const attached = await reader().readForTargets({
        spaceId,
        userId,
        targets: [{ documentId: empireId, uri: "~/spaces/world/factions/empire" }],
        alreadyShown: async () => new Set(),
      });
      expect(attached.instructions.map((i) => i.address)).toEqual([
        "~/spaces/world/AGENTS.md",
        "~/spaces/world/factions/AGENTS.md",
      ]);

      await createAgentsMd(personalListId, null, "Personal root rule");
      const styleId = await seed.folder(personalListId, "style");
      await createAgentsMd(personalListId, styleId, "Style rule");
      const voiceId = (await seed.document(personalListId, "style/voice")) as DocumentId;

      const personal = await reader().readForTargets({
        spaceId,
        userId,
        targets: [{ documentId: voiceId, uri: "~/spaces/me/style/voice" }],
        alreadyShown: async () => new Set(),
      });
      expect(personal.instructions.map((i) => i.address)).toEqual(["~/spaces/me/style/AGENTS.md"]);
    });
  });
}
