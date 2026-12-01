import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createDrizzleGivenAddresses } from "../adapters/drizzle-given-addresses.js";

const RUN = process.env.RUN_DB_TESTS === "1" && process.env.DATABASE_URL;
if (!RUN) {
  describe.skip("user turn admission ledger (postgres)", () => {});
} else {
  describe("user turn admission ledger (postgres)", async () => {
    const { createDb } = await import("@meridian/database");
    const schema = await import("@meridian/database/schema");
    const { conformanceUserValues } = await import(
      "@meridian/database/__test-support__/db-fixtures"
    );
    const { deleteDrizzleRows } = await import("../../../test-support/drizzle-reset.js");
    const { createDrizzleRepositoriesForTest } = await import(
      "../../../test-support/thread-repositories.js"
    );
    const { createDrizzleEventJournalReader } = await import(
      "../../threads/adapters/drizzle/event-reader.js"
    );
    const { createDrizzleEventJournalWriter } = await import(
      "../../threads/adapters/drizzle/event-writer.js"
    );
    const { createThreadEventHub } = await import("../../threads/thread-event-hub.js");
    const { createNoopEventSink } = await import("../../observability/index.js");
    const { createDrizzleAdmissionRecords } = await import("./drizzle-admission-records.js");
    const { createWriterTurnProducer } = await import("./writer-turn-producer.js");
    const { createUserTurnAdmission } = await import("./user-turn-admission.js");
    const { createTestDrizzleDelivery } = await import(
      "../loop/__tests__/test-drizzle-delivery.js"
    );
    const { createDrizzleInbox } = await import("../adapters/drizzle-inbox.js");
    const { threadHasLiveWork } = await import("./thread-has-live-work.js");
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL disappeared after the DB test gate");
    const firstDb = createDb(url, { max: 2 });
    const secondDb = createDb(url, { max: 2 });
    const retireRecords = createDrizzleAdmissionRecords(secondDb);
    const USER = "00000000-0000-4000-8000-000000000f51";
    const PROJECT = "00000000-0000-4000-8000-000000000f52";
    const THREAD = "00000000-0000-4000-8000-000000000f53" as never;
    const WORK = "00000000-0000-4000-8000-000000000f55" as never;
    const ROLLBACK_THREAD = "00000000-0000-4000-8000-000000000f54" as never;
    const SOURCE = "00000000-0000-4000-8000-000000000f58" as never;
    const DOCUMENT = "00000000-0000-4000-8000-000000000f59" as never;
    const ROLLBACK_DOCUMENT = "00000000-0000-4000-8000-000000000f60" as never;

    beforeEach(async () => {
      await deleteDrizzleRows(firstDb, [schema.users]);
      await firstDb.insert(schema.users).values(conformanceUserValues(USER, "admission"));
      await firstDb
        .insert(schema.projects)
        .values({ id: PROJECT, userId: USER, name: "Admission", slug: "admission" });
      await firstDb.insert(schema.threads).values({
        rootThreadId: THREAD,
        id: THREAD,
        projectId: PROJECT,
        createdByUserId: USER,
        title: "",
        kind: "primary",
      });
      await firstDb.insert(schema.works).values({
        id: WORK,
        projectId: PROJECT,
        createdByUserId: USER,
        name: "Admission Work",
        handle: "w1",
      });
      await firstDb.insert(schema.threadWorks).values({
        threadId: THREAD,
        workId: WORK,
        projectId: PROJECT,
        isPrimary: true,
      });
    });
    afterAll(async () => {
      await firstDb.close();
      await secondDb.close();
    });

    async function seedUpload(documentId: string, suffix: string) {
      const uri = `uploads://@c1/map-${suffix}.png`;
      const { treeSeeder } = await import("../../../test-support/tree-seed.js");
      await treeSeeder(firstDb).file(
        SOURCE,
        `map-${suffix}.png`,
        { storageKey: `uploads/${PROJECT}/${documentId}`, mime: "image/png", size: 1 },
        { id: documentId },
      );
      await firstDb.insert(schema.uploadIntakes).values({
        projectId: PROJECT,
        intakeId: `intake-${suffix}`,
        actorUserId: USER,
        ownerThreadId: THREAD,
        contextSourceId: SOURCE,
        documentId: documentId as never,
        filename: `map-${suffix}.png`,
        mimeType: "image/png",
        sizeBytes: 1,
        finalPath: `map-${suffix}.png`,
        objectKey: `uploads/${PROJECT}/${documentId}`,
        fileType: "png",
        state: "finalized",
      });
      return uri;
    }

    async function composeAdmission(
      input: {
        documentId: string;
        uri: string;
        afterProvenance?: () => Promise<void>;
        prepareLookup?: () => Promise<void>;
      },
      db = firstDb,
    ) {
      const repos = createDrizzleRepositoriesForTest(db);
      const records = createDrizzleAdmissionRecords(db);
      const eventReader = createDrizzleEventJournalReader(db);
      const hub = createThreadEventHub({
        journalWriter: createDrizzleEventJournalWriter(db),
        journalReader: eventReader,
        eventSink: createNoopEventSink(),
      });
      const delivery = createTestDrizzleDelivery(db, { repos, eventWriter: hub });
      return createUserTurnAdmission({
        chatMedia: {
          admit: async () => ({ mediaType: "image/png", sizeBytes: 5, name: "image.png" }),
        },
        records,
        availability: {
          async placed() {
            await input.prepareLookup?.();
            return {
              folders: new Map(),
              inconsistent: new Set(),
              documents: new Map([
                [
                  input.documentId,
                  {
                    authority: {
                      kind: "work",
                      projectId: PROJECT,
                      workId: "00000000-0000-4000-8000-000000000f70",
                      workHandle: null,
                    },
                    entry: {
                      kind: "file",
                      entryId: input.documentId,
                      uri: input.uri,
                      editable: false,
                      disposition: "binary",
                      fileType: "image",
                      mimeType: "image/png",
                      scope: {
                        kind: "work",
                        projectId: PROJECT,
                        workId: "00000000-0000-4000-8000-000000000f70",
                      },
                      sourceId: SOURCE,
                      parentId: SOURCE,
                      name: "map.png",
                      aliases: [],

                      hasProperties: false,
                      path: ["map.png"],
                      provisionalName: false,
                    },
                  },
                ],
              ]),
            };
          },
        } as never,
        async threadProject() {
          return PROJECT;
        },
        async verifyChatUpload() {
          return true;
        },
        producer: createWriterTurnProducer({
          givenAddresses: createDrizzleGivenAddresses(db),
          threadHasLiveWork: (threadId) => threadHasLiveWork(db, threadId),
          inbox: createDrizzleInbox(db),
          persistence: { repos, eventWriter: hub },
          hub,
          runner: { getRunningTurn: () => null },
          turns: repos.turns,
          delivery,
          asks: { repliedInChat: async () => {} },
          records,
          async attachDocument(threadId, documentId, relationship) {
            const attached = await repos.threadDocuments.attach(
              threadId as never,
              documentId,
              relationship,
            );
            await input.afterProvenance?.();
            return attached;
          },
        }),
      });
    }

    it("admits sends while the thread's Work is archived", async () => {
      const service = await composeAdmission({ documentId: DOCUMENT, uri: "" });
      await firstDb
        .update(schema.works)
        .set({ archivedAt: new Date() })
        .where(eq(schema.works.id, WORK));

      const request = {
        actorUserId: USER as never,
        threadId: THREAD,
        submissionId: "archived-send",
        text: "Continue",
        blocks: [{ type: "text" as const, text: "Continue" }],
        references: [],
      };
      await expect(service.admit(request)).resolves.toMatchObject({ kind: "accepted" });
      await expect(firstDb.select().from(schema.turns)).resolves.toHaveLength(1);
    });

    it("persists ordered occurrences, replays their actual sparse cursor, and rolls the whole accepted settlement back together", async () => {
      await firstDb.insert(schema.threads).values({
        rootThreadId: ROLLBACK_THREAD,
        id: ROLLBACK_THREAD,
        projectId: PROJECT,
        createdByUserId: USER,
        title: "",
        kind: "primary",
      });
      await firstDb.insert(schema.threadWorks).values({
        threadId: ROLLBACK_THREAD,
        workId: WORK,
        projectId: PROJECT,
        isPrimary: true,
      });
      await firstDb.insert(schema.contextSources).values({
        id: SOURCE,
        projectId: PROJECT,
        slug: "uploads",
        scope: "chat",
        chatThreadId: THREAD,
      });
      const uri = await seedUpload(DOCUMENT, "commit");
      const rollbackUri = await seedUpload(ROLLBACK_DOCUMENT, "rollback");
      const spelled = (referenceUri: string) => `[Gate Map](${referenceUri})`;
      const admission = (threadId: typeof THREAD, documentId: string, referenceUri: string) => ({
        actorUserId: USER as never,
        threadId,
        submissionId: `occurrences-${documentId}`,
        text: `Compare ${spelled(referenceUri)}\nwith ${spelled(referenceUri)}`,
        blocks: [
          { type: "text" as const, text: "Compare " },
          {
            type: "reference" as const,
            kind: "document" as const,
            text: spelled(referenceUri),
            documentId,
            uri: referenceUri,
          },
          { type: "image" as const, documentId, uri: referenceUri },
          { type: "text" as const, text: "\nwith " },
          {
            type: "reference" as const,
            kind: "document" as const,
            text: spelled(referenceUri),
            documentId,
            uri: referenceUri,
          },
          { type: "image" as const, documentId, uri: referenceUri },
        ],
        references: [
          {
            documentId,
            uri: referenceUri,
            kind: "document" as const,
            purpose: "reference" as const,
          },
        ],
      });

      const service = await composeAdmission({ documentId: DOCUMENT, uri });
      const request = admission(THREAD, DOCUMENT, uri);
      const accepted = await service.admit(request);
      expect(accepted).toMatchObject({ kind: "accepted" });
      if (accepted.kind !== "accepted" && accepted.kind !== "already-accepted") {
        throw new Error("expected accepted admission");
      }
      const persisted = (await firstDb.select().from(schema.turnBlocks)).sort(
        (left, right) => left.sequence - right.sequence,
      );
      expect(persisted.map((block) => block.blockType)).toEqual([
        "text",
        "text",
        "media",
        "text",
        "text",
        "media",
      ]);
      expect(persisted.map((block) => block.sequence)).toEqual([0, 1, 2, 3, 4, 5]);
      expect(persisted[1]).toMatchObject({
        blockType: "text",
        modelText: spelled(uri),
        content: {
          type: "reference",
          kind: "document",
          text: spelled(uri),
          documentId: DOCUMENT,
          uri,
        },
      });
      expect(persisted[4]).toMatchObject({
        blockType: "text",
        modelText: spelled(uri),
        content: {
          type: "reference",
          kind: "document",
          text: spelled(uri),
          documentId: DOCUMENT,
          uri,
        },
      });
      expect(persisted.filter((block) => block.blockType === "media")).toHaveLength(2);
      await expect(service.admit(request)).resolves.toMatchObject({
        kind: "already-accepted",
        snapshotFloorNextSeq: (accepted as { snapshotFloorNextSeq: string }).snapshotFloorNextSeq,
      });
      await expect(
        service.admit({
          ...request,
          blocks: request.blocks.map((block, index) =>
            index === 1 && block.type === "reference"
              ? { ...block, text: `[Moved Map](${uri})` }
              : block,
          ),
        }),
      ).rejects.toMatchObject({ code: "idempotency_conflict" });
      await expect(firstDb.select().from(schema.userTurnAdmissions)).resolves.toEqual(
        expect.arrayContaining([expect.objectContaining({ state: "accepted" })]),
      );
      await expect(firstDb.select().from(schema.threadDocuments)).resolves.toEqual([
        expect.objectContaining({
          threadId: THREAD,
          documentId: DOCUMENT,
          relationship: "reading",
        }),
      ]);

      const rollbackService = await composeAdmission({
        documentId: ROLLBACK_DOCUMENT,
        uri: rollbackUri,
        async afterProvenance() {
          throw new Error("rollback after provenance");
        },
      });
      const rollbackRequest = admission(ROLLBACK_THREAD, ROLLBACK_DOCUMENT, rollbackUri);
      await expect(rollbackService.admit(rollbackRequest)).rejects.toThrow(
        "rollback after provenance",
      );
      const allTurns = await firstDb.select().from(schema.turns);
      expect(allTurns.filter((turn) => turn.threadId === ROLLBACK_THREAD)).toHaveLength(0);
      const allAdmissions = await firstDb.select().from(schema.userTurnAdmissions);
      expect(allAdmissions.find((row) => row.threadId === ROLLBACK_THREAD)).toBeUndefined();
      const inbox = await firstDb.select().from(schema.threadInboxMessages);
      expect(inbox.some((row) => row.threadId === ROLLBACK_THREAD)).toBe(false);
      await expect(rollbackService.lookup(rollbackRequest)).resolves.toMatchObject({
        kind: "not-seen",
      });
      const provenance = await firstDb.select().from(schema.threadDocuments);
      expect(provenance.some((row) => row.threadId === ROLLBACK_THREAD)).toBe(false);
      const recovered = await composeAdmission({ documentId: ROLLBACK_DOCUMENT, uri: rollbackUri });
      await expect(recovered.admit(rollbackRequest)).resolves.toMatchObject({ kind: "accepted" });
    });

    const textSend = (submissionId: string) => ({
      actorUserId: USER as never,
      threadId: THREAD,
      submissionId,
      blocks: [{ type: "text" as const, text: "Keep writing" }],
      references: [],
    });

    it("commits exactly one turn and inbox entry for concurrent sends of the same submission", async () => {
      const first = await composeAdmission({ documentId: DOCUMENT, uri: "" });
      const second = await composeAdmission({ documentId: DOCUMENT, uri: "" }, secondDb);
      const request = textSend("contended");
      const outcomes = await Promise.all([first.admit(request), second.admit(request)]);
      expect(outcomes.map(({ kind }) => kind).sort()).toEqual(["accepted", "already-accepted"]);
      const [turn] = await firstDb.select().from(schema.turns);
      for (const outcome of outcomes) expect(outcome).toMatchObject({ userTurnId: turn?.id });
      await expect(firstDb.select().from(schema.turns)).resolves.toHaveLength(1);
      await expect(firstDb.select().from(schema.threadInboxMessages)).resolves.toHaveLength(1);
    });

    it("returns the accepted winner when admission holds the turn-start lock first", async () => {
      const { createDrizzleThreadLock } = await import("../adapters/drizzle-thread-lock.js");
      const threadLock = createDrizzleThreadLock(firstDb);
      const service = await composeAdmission({ documentId: DOCUMENT, uri: "" });
      const request = textSend("admission-first");
      let enter!: () => void;
      const entered = new Promise<void>((resolve) => {
        enter = resolve;
      });
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      const admission = threadLock.withThreadLock(THREAD, async () => {
        const result = await service.admit(request);
        enter();
        await barrier;
        return result;
      });
      const beforeCommit = await Promise.race([entered, admission]);
      expect(beforeCommit).toBeUndefined();
      let retirement: ReturnType<typeof retireRecords.retire>;
      try {
        await expect(retireRecords.lookup(THREAD, request.submissionId)).resolves.toBeNull();
        retirement = retireRecords.retire(request);
      } finally {
        release();
      }
      const accepted = await admission;
      expect(accepted.kind).toBe("accepted");
      await expect(retirement).resolves.toEqual({ ...accepted, kind: "already-accepted" });
    });

    it("retirement of an unseen identity prevents delayed acceptance", async () => {
      const request = textSend("retirement-first");
      const service = await composeAdmission({
        documentId: DOCUMENT,
        uri: "",
        async prepareLookup() {
          await expect(retireRecords.retire(request)).resolves.toMatchObject({ kind: "retired" });
        },
      });
      await expect(service.admit(request)).resolves.toMatchObject({ kind: "retired" });
      await expect(firstDb.select().from(schema.turns)).resolves.toHaveLength(0);
      await expect(firstDb.select().from(schema.threadInboxMessages)).resolves.toHaveLength(0);
    });
  });
}
