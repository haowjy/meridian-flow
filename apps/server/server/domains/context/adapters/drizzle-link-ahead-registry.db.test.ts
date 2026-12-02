import { createDb, type Database } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import {
  contextSources,
  linkAheadRefs,
  projects,
  threads,
  users,
  works,
} from "@meridian/database/schema";
import { applyDraft, LIVE, undoApply } from "@meridian/project-tree";
import { eq } from "drizzle-orm";
import type { Schema } from "prosemirror-model";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  runInCommandTransaction,
  runInDrizzleTransaction,
} from "../../../shared/drizzle-transaction.js";
import { useComposedRuntimes } from "../../../test-support/composed-runtime.js";
import { draftTreeScenario } from "../../../test-support/draft-tree-scenario.js";
import { deleteDrizzleRows } from "../../../test-support/drizzle-reset.js";
import { treeListOfSource, treeSeeder } from "../../../test-support/tree-seed.js";
import { createScopedDocumentLinks } from "../../collab/domain/document-links-port.js";
import {
  createTestDocumentLinkScopes,
  createTestLinkAheadRegistry,
} from "../../collab/test-support/document-link-scopes.js";

const DATABASE_URL = process.env.DATABASE_URL;
const RUN =
  (process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true") && DATABASE_URL;

if (!RUN) {
  describe.skip("ahead-ref registry (postgres)", () => {});
} else {
  describe("ahead-ref registry (postgres)", () => {
    const USER = "00000000-0000-4000-8000-000000000b01";
    const PROJECT = "00000000-0000-4000-8000-000000000b02";
    const SOURCE = "00000000-0000-4000-8000-000000000b03";
    const DOCUMENT = "00000000-0000-4000-8000-000000000b04";
    const AHEAD = "00000000-0000-4000-8000-000000000b05";
    const NO_WORK = "00000000-0000-4000-8000-000000000b08";
    const DOCUMENT_2 = "00000000-0000-4000-8000-000000000b0a";
    const _OTHER_PROJECT = "00000000-0000-4000-8000-000000000b0c";
    const _OTHER_SOURCE = "00000000-0000-4000-8000-000000000b0d";
    const SOURCES = {
      manuscript: SOURCE,
      scratch: "00000000-0000-4000-8000-000000000b0b",
    } as const;
    type Scheme = keyof typeof SOURCES;
    const addressFor = (scheme: Scheme) =>
      scheme === "manuscript"
        ? "manuscript/chapter.toml"
        : ".meridian/works/w1/scratch/chapter.toml";
    const registrationFor = (scheme: Scheme, aheadId = AHEAD) => ({
      aheadId,
      holderProjectId: PROJECT as never,
      address: addressFor(scheme),
    });
    const registration = registrationFor("manuscript");
    const database = createDb(DATABASE_URL, { max: 4 });

    async function seed() {
      await deleteDrizzleRows(database, [users]);
      await database.insert(users).values(conformanceUserValues(USER, "ahead-registry"));
      await database.insert(projects).values({ id: PROJECT, userId: USER, name: "Ahead Project" });
      await database.insert(works).values({
        id: NO_WORK,
        projectId: PROJECT,
        createdByUserId: USER,
        name: "Notes",
        handle: "w1",
        isNoWork: false,
      });
      await database
        .insert(contextSources)
        .values({ id: SOURCE, projectId: PROJECT, slug: "manuscript" });
      for (const scheme of ["scratch"] as const) {
        await database.insert(contextSources).values({
          id: SOURCES[scheme],
          workId: NO_WORK,
          scope: "work",
          slug: scheme,
        });
      }
    }
    const insertDocument = (db: Database, scheme: Scheme = "manuscript", id = DOCUMENT) =>
      treeSeeder(db).document(SOURCES[scheme], "chapter.toml", { id });
    const settledIds = async () =>
      (await database.select({ id: linkAheadRefs.settledDocumentId }).from(linkAheadRefs)).map(
        (row) => row.id,
      );
    const keyed = <T>(operation: () => Promise<T>) =>
      runInDrizzleTransaction(
        database,
        { label: "test.ahead_register", writeKeys: { projects: [PROJECT], accounts: [USER] } },
        operation,
      );
    const newRegistry = (db: Database) => {
      const registry = createTestLinkAheadRegistry(db);
      return {
        register: (rows: Parameters<typeof registry.register>[0]) =>
          keyed(() => registry.register(rows)),
        settleArrivals: (ids: Parameters<typeof registry.settleArrivals>[0]) =>
          keyed(() => registry.settleArrivals(ids)),
      };
    };

    beforeEach(seed);
    afterAll(async () => {
      await deleteDrizzleRows(database, [users]);
      await database.close();
    });

    it("settles an occupied address at registration, once: later occupants and re-registration never retarget", async () => {
      await insertDocument(database);
      const registry = newRegistry(database);
      await registry.register([registration]);
      expect(await settledIds()).toEqual([DOCUMENT]);
      const [first] = await database.select().from(linkAheadRefs);

      await treeSeeder(database).store.submit({
        lists: [await treeListOfSource(database, SOURCE)],
        make: ([{ writer }]) => {
          writer.delete(LIVE, "system", DOCUMENT);
        },
      });
      await insertDocument(database, "manuscript", DOCUMENT_2);
      expect(await registry.settleArrivals([DOCUMENT_2 as never])).toBe(0);
      await registry.register([registration]);
      const [after] = await database.select().from(linkAheadRefs);
      expect(after?.settledDocumentId).toBe(DOCUMENT);
      expect(after?.settledAt).toEqual(first?.settledAt);

      await expect(
        registry.register([{ ...registration, address: "manuscript/other.toml" }]),
      ).rejects.toThrow(/another address/);

      const orphan = { ...registration, aheadId: "00000000-0000-4000-8000-000000000b06" };
      await registry.register([orphan]);
      await expect(
        keyed(async () => {
          await registry.register([{ ...registration, aheadId: DOCUMENT_2 }]);
          throw new Error("caller rolls back");
        }),
      ).rejects.toThrow("caller rolls back");
      expect(await database.select().from(linkAheadRefs)).toHaveLength(2);

      const inside = { ...registration, aheadId: "00000000-0000-4000-8000-000000000b07" };
      await expect(
        runInDrizzleTransaction(database, () =>
          createTestLinkAheadRegistry(database).register([inside]),
        ),
      ).rejects.toThrow(/Missing write keys/i);
      expect(await database.select().from(linkAheadRefs)).toHaveLength(2);
    });

    it("keeps same-path ahead refs separate for two chat lineages", async () => {
      const ROOTS = [
        "00000000-0000-4000-8000-000000000c01",
        "00000000-0000-4000-8000-000000000c02",
      ];
      const SOURCES = [
        "00000000-0000-4000-8000-000000000c03",
        "00000000-0000-4000-8000-000000000c04",
      ];
      for (const [i, root] of ROOTS.entries()) {
        await database.insert(threads).values({
          id: root,
          projectId: PROJECT,
          createdByUserId: USER,
          rootThreadId: root,
          ref: `c${i + 1}`,
        });
        await database.insert(contextSources).values({
          id: SOURCES[i],
          projectId: PROJECT,
          rootThreadId: root,
          scope: "lineage",
          slug: "scratch",
        });
      }
      const registry = newRegistry(database);
      await registry.register([
        { ...registration, address: ".meridian/chats/c1/scratch/note.toml" },
        { ...registration, aheadId: DOCUMENT_2, address: ".meridian/chats/c2/scratch/note.toml" },
      ]);
      await treeSeeder(database).document(SOURCES[0], "note.toml", { id: DOCUMENT });
      expect(
        await database.select().from(linkAheadRefs).orderBy(linkAheadRefs.aheadId),
      ).toMatchObject([
        { aheadId: AHEAD, rootThreadId: ROOTS[0], settledDocumentId: DOCUMENT },
        { aheadId: DOCUMENT_2, rootThreadId: ROOTS[1], settledDocumentId: null },
      ]);
    });

    it("normalizes ahead ids and requires an exact qualified address", async () => {
      const registry = newRegistry(database);
      await insertDocument(database);
      await registry.register([{ ...registration, aheadId: AHEAD.toUpperCase() }]);
      expect(await database.select().from(linkAheadRefs)).toEqual([
        expect.objectContaining({ aheadId: AHEAD, settledDocumentId: DOCUMENT }),
      ]);
      await registry.register([{ ...registration, aheadId: AHEAD.toUpperCase() }]);

      for (const address of [
        ".meridian/scratch/@/trailing.",
        ".meridian/scratch/@/.hidden",
        ".meridian/scratch/@/noext",
        ".meridian/scratch/contextual.toml",
      ]) {
        await expect(
          registry.register([{ ...registration, aheadId: DOCUMENT_2, address }]),
        ).rejects.toBeInstanceOf(RangeError);
      }
      expect(await database.select().from(linkAheadRefs)).toHaveLength(1);

      let seed = 913;
      const segment = () =>
        Array.from({ length: 90 }, () => {
          seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
          return String.fromCharCode(0x4e00 + (seed % 18_000));
        }).join("");
      const long = `manuscript/${Array.from({ length: 18 }, segment).join("/")}.toml`;
      const longRegistration = { ...registration, aheadId: DOCUMENT_2, address: long };
      await expect.soft(registry.register([longRegistration])).resolves.toBeUndefined();
      await expect.soft(registry.register([longRegistration])).resolves.toBeUndefined();
      expect
        .soft(
          (
            await database
              .select({ path: linkAheadRefs.path, settled: linkAheadRefs.settledDocumentId })
              .from(linkAheadRefs)
              .where(eq(linkAheadRefs.aheadId, DOCUMENT_2))
          ).map((row) => [`manuscript/${row.path}`, row.settled]),
        )
        .toEqual([[long, null]]);
    });

    describe("written in a draft, or typed by the writer", () => {
      const db = createDb(DATABASE_URL, { max: 12 });
      afterAll(() => db.close());
      const runtimes = useComposedRuntimes(() => db);
      const KAEL = "manuscript/lore/kael";

      async function registryRow(aheadId: string) {
        const [ref] = await db
          .select({ settled: linkAheadRefs.settledDocumentId })
          .from(linkAheadRefs)
          .where(eq(linkAheadRefs.aheadId, aheadId));
        return { registered: ref !== undefined, live: ref?.settled ?? null };
      }

      it("registers a draft's ref globally and leaves it unbound until a live document arrives (12a)", async () => {
        const runtime = await runtimes.compose();
        const scenario = await draftTreeScenario(db, { runtime, runtimes });
        const work = await scenario.work("Ascension", "draft");
        const kael = await scenario.model(work).create("lore/kael", "Kael, the smith.");
        const registry = createTestLinkAheadRegistry(db);
        const at = { holderProjectId: scenario.project.id, address: KAEL };
        const typed = crypto.randomUUID();
        const projectKeys = {
          label: "test.ahead_register",
          writeKeys: { projects: [scenario.project.id] },
        };
        await runInDrizzleTransaction(db, projectKeys, async () => {
          await registry.register([{ ...at, aheadId: typed }]);
          await registry.register([{ ...at, aheadId: typed }]);
        });
        expect
          .soft(await registryRow(typed), "registered once, not bound to the draft's document")
          .toEqual({ registered: true, live: null });
        const links = createScopedDocumentLinks({
          scopes: createTestDocumentLinkScopes(db),
          registrar: registry,
        });
        const minted = crypto.randomUUID();
        await runInCommandTransaction(db, projectKeys, () =>
          links.registerAhead([{ ref: `ahead:${minted}`, ...at, view: { kind: "live" } }]),
        );
        expect.soft(await registryRow(minted)).toEqual({ registered: true, live: null });
        const live = await scenario.writer.createDocument("lore/kael", "Kael, live.");
        for (const aheadId of [typed, minted]) {
          expect.soft(await registryRow(aheadId), "bound to the live document").toEqual({
            registered: true,
            live,
          });
        }
        expect.soft(live, "a live create at the address makes its own document").not.toBe(kael);
      });

      it("returns a Live settlement to its draft on Undo of Apply", async () => {
        const runtime = await runtimes.compose();
        const scenario = await draftTreeScenario(db, { runtime, runtimes });
        const work = await scenario.work("Ascension", "draft");
        const kael = await scenario.model(work).create("lore/kael", "Kael, the smith.");
        const { id: draftId } = await scenario.draftOf(work);
        const aheadId = crypto.randomUUID();
        await runInDrizzleTransaction(
          db,
          { label: "test.ahead_register", writeKeys: { projects: [scenario.project.id] } },
          () =>
            runtime.fixtures.linkAheadRegistry.register([
              { aheadId, address: KAEL, holderProjectId: scenario.project.id, draftId },
            ]),
        );
        const tree = treeSeeder(db).store;
        const lists = [await treeListOfSource(db, scenario.project.sources.manuscript)];
        const { result: command } = await tree.submit({
          lists,
          make: ([{ writer }]) =>
            applyDraft(writer, draftId, "system", crypto.randomUUID()).command,
        });
        const open = (view: typeof work | "live") =>
          scenario.linkAnswer({ view, ref: `ahead:${aheadId}`, href: `/${KAEL}`, baseUri: null });
        expect((await open("live")).answer).toMatchObject({
          state: "document",
          document: { id: kael },
        });
        await tree.submit({
          lists,
          make: ([{ writer }]) => undoApply(writer, command, "system", crypto.randomUUID()),
        });
        expect.soft((await open("live")).answer).toMatchObject({ state: "missing" });
        expect((await open(work)).answer).toMatchObject({
          state: "document",
          document: { id: kael },
          inDraft: true,
        });
      });

      it("registers the writer's link when the document derives, best effort and globally (L-3)", async () => {
        const runtime = await runtimes.compose();
        const scenario = await draftTreeScenario(db, { runtime, runtimes });
        const chapter = await scenario.writer.createDocument("chapter-two", "The forge was cold.");
        const link =
          (aheadId: string, href = KAEL) =>
          (schema: Schema) =>
            schema.nodes.paragraph.create(
              null,
              schema.text("Kael", [
                schema.marks.link.create({ href, ref: `ahead:${aheadId}`, title: null }),
              ]),
            );
        const derive = () => runtime.app.documentSync.documentDerivations.derive(chapter);
        const typed = crypto.randomUUID();
        await scenario.writer.editLive(chapter, (schema) => [link(typed)(schema)]);
        await derive();
        expect
          .soft(await registryRow(typed), "after the debounce, registered and unbound")
          .toEqual({ registered: true, live: null });

        const [ghost, beside] = [crypto.randomUUID(), crypto.randomUUID()];
        await scenario.writer.editLive(chapter, (schema) => [
          link(beside)(schema),
          link(ghost, ".meridian/works/w98/scratch/notes")(schema),
        ]);
        await derive();
        expect.soft((await registryRow(beside)).registered, "the valid ref registers").toBe(true);
        expect
          .soft((await registryRow(ghost)).registered, "the refused one has no row")
          .toBe(false);
      });
    });
  });
}
