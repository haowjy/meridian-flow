import { numberedView } from "@meridian/agent-edit";
import { NO_OVERRIDES } from "@meridian/contracts/threads";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createInMemoryLevelFiles } from "../../../test-support/in-memory-level-files.js";
import { createQuietDrizzleJournalWriter } from "../../../test-support/journal-writer.js";
import { waitForWrite } from "../../../test-support/lock-interleave.js";
import {
  findThreadMediaInclusions,
  listLocalConversationTurns,
} from "../../../test-support/thread-repositories.js";
import { createProjectRepositoryForTest } from "../../projects/test-support/project-repository.js";
import { keepOpenInstructions } from "../../runtime/index.js";
import { turnGraph } from "../ports/turn-graph.js";
import {
  resetThreadWorkRaceFixture,
  THREAD_WORK_RACE,
} from "../test-support/thread-work-postgres-harness.js";

const RUN = process.env.RUN_DB_TESTS === "1" || process.env.RUN_DB_TESTS === "true";
const DATABASE_URL = process.env.DATABASE_URL;
if (!RUN || !DATABASE_URL) describe.skip("conversation derivation (postgres)", () => {});
else
  describe("conversation derivation (postgres)", async () => {
    const { createDb } = await import("@meridian/database");
    const schema = await import("@meridian/database/schema");
    const { eq } = await import("drizzle-orm");
    const { createBoundAgentCatalog, createDrizzleAgentRevisionStore } = await import(
      "../../packages/index.js"
    );
    const { hashPromptBakeContent } = await import("./prompt-bake-hash.js");
    const { deleteDrizzleRows } = await import("../../../test-support/drizzle-reset.js");
    const {
      DerivedSourceNotFoundError,
      forkThreadAgent,
      HandoffInProgressError,
      handoffThreadAgent,
    } = await import("./derive-conversation.js");
    const { createRuntimeHarness } = await import(
      "../../runtime/loop/__tests__/runtime-harness.js"
    );
    const { createConversationSummarizer } = await import(
      "../../runtime/summary/conversation-summarizer.js"
    );
    const { generateHandoffBrief } = await import("../../runtime/handoff/brief-request.js");
    const db = createDb(DATABASE_URL, { max: 6 });
    const repos = (
      await import("../../../test-support/thread-repositories.js")
    ).createDrizzleRepositoriesForTest(db);
    const revisions = createDrizzleAgentRevisionStore(db);
    const eventWriter = createQuietDrizzleJournalWriter(db);
    const ids = THREAD_WORK_RACE;
    beforeEach(async () => resetThreadWorkRaceFixture(db));
    afterAll(() => db.close());

    async function setupSource() {
      const projects = createProjectRepositoryForTest({ db });
      const levels = createInMemoryLevelFiles();
      const agentCatalog = createBoundAgentCatalog({
        offeredModels: [],
        store: revisions,
        levelFiles: levels,
        builtins: [],
        modelFor: (name) => name ?? "gpt-5.6-luna",
        modelUnavailable: () => [],
      });
      const slug = `fork-agent-${crypto.randomUUID()}`;
      levels.write(
        "user",
        `agents/${slug}.md`,
        "---\nname: Writer\nmode: primary\n---\n\nWriter prompt.",
      );
      await agentCatalog.savePackages(ids.userId, { packages: [{ level: "user", folder: "" }] });
      const listed = (await agentCatalog.list(ids.userId, {})).agents.find(
        (item) => item.slug === slug,
      );
      if (!listed?.selection) throw new Error("Fixture Agent unavailable");
      const agent = { slug, selection: listed.selection };
      const selection = await agentCatalog.resolvePrimary(
        ids.userId,
        agent.selection,
        ids.projectId,
      );
      if (!selection.ok) throw new Error("Could not resolve fixture Agent");
      const configuration = { ...selection.configuration, model: "retained-model" };
      const invocationOverlay = {
        appendSystemPrompt: "Retained invocation note.",
        overrides: { effort: "high" as const },
      };

      const source = await repos.threads.findById(ids.threadId);
      if (!source) throw new Error("Could not find fixture source thread");
      await repos.threadWorks.addMembership(source.id, ids.noWorkId, true, ids.projectId);
      await revisions.bindThread(
        source.id,
        selection.revision.id,
        configuration,
        invocationOverlay,
      );

      const runtime = createRuntimeHarness(db, { repos, eventWriter });
      const deps = {
        threads: repos.threads,
        threadWorks: repos.threadWorks,
        turns: repos.turns,
        promptBakes: repos.promptBakes,
        mediaInclusions: repos.mediaInclusions,
        blocks: repos.blocks,
        threadDocuments: repos.threadDocuments,
        transaction: repos.transaction,
        projects,
        works: {
          async findNoWork() {
            return { id: ids.noWorkId } as never;
          },
        },
        workContextNotices: { async threadChanged() {} },
        agentCatalog,
        agentRevisions: revisions,
        eventWriter,
        effectiveWriteMode: (id: string) => runtime.delivery.effectiveWriteMode(id as never),
      };
      const firstTurn = await repos.turns.create({
        threadId: source.id,
        role: "assistant",
        origin: "assistant",
        status: "complete",
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      return {
        source,
        deps,
        runtime,
        levels,
        agentCatalog,
        agent,
        selection,
        configuration,
        invocationOverlay,
        firstTurn,
      };
    }

    async function createFork(
      source: { id: string; userId: string },
      deps: Parameters<typeof forkThreadAgent>[0],
      input: { id?: string; originTurnId: string },
    ) {
      return forkThreadAgent(deps, {
        id: input.id ?? crypto.randomUUID(),
        threadId: source.id,
        userId: source.userId,
        originTurnId: input.originTurnId,
      });
    }

    it("forks a shared chat into a fresh private lineage for both creators and collaborators", async () => {
      const { source, deps, agentCatalog, levels, firstTurn } = await setupSource();
      const actor = crypto.randomUUID();
      await db.insert(schema.users).values(conformanceUserValues(actor, "collaborator-fork"));
      await db
        .insert(schema.spaceMembers)
        .values({ spaceId: source.projectId, userId: actor, role: "edit" });
      levels.write(
        "user",
        "agents/collaborator.md",
        "---\nname: Collaborator\nmode: primary\n---\n\nCollaborator prompt.",
      );
      await agentCatalog.savePackages(actor, { packages: [{ level: "user", folder: "" }] });
      const selected = (await agentCatalog.list(actor, {})).agents.find(
        ({ slug }) => slug === "collaborator",
      )?.selection;
      if (!selected) throw new Error("The collaborator's Agent was not saved");
      const input = {
        id: crypto.randomUUID(),
        threadId: source.id,
        userId: actor,
        originTurnId: firstTurn.id,
        agentSelection: selected,
      };
      await expect(forkThreadAgent(deps, input)).rejects.toBeInstanceOf(DerivedSourceNotFoundError);
      await db
        .update(schema.threads)
        .set({ visibility: "space" })
        .where(eq(schema.threads.id, source.id));
      const child = await repos.threads.createSubagent({
        userId: source.userId,
        projectId: source.projectId,
        aiWriteMode: "draft",
        rootThreadId: source.id,
        parentThreadId: source.id,
        originTurnId: firstTurn.id,
        spawnDepth: 1,
      });
      expect(child.visibility).toBe("space");
      const ownFork = await createFork(source, deps, { originTurnId: firstTurn.id });
      expect(ownFork.thread).toMatchObject({
        visibility: "private",
        rootThreadId: ownFork.thread.id,
        userId: source.userId,
      });
      expect(ownFork.thread.draftId).not.toBe(source.draftId);
      const fork = await forkThreadAgent(deps, input);
      expect(fork.thread).toMatchObject({
        id: input.id,
        userId: actor,
        visibility: "private",
        rootThreadId: input.id,
        initialPromptBakeId: null,
        agentName: "Collaborator",
      });
      expect(fork.thread.draftId).not.toBe(source.draftId);
      expect((await revisions.readThreadBinding(fork.thread.id))?.invocationOverlay).toBeNull();
    });

    it("hides missing and unowned source threads as not found", async () => {
      const fixture = await setupSource();
      await expect(
        forkThreadAgent(fixture.deps, {
          id: crypto.randomUUID(),
          threadId: crypto.randomUUID(),
          userId: ids.userId,
          originTurnId: crypto.randomUUID(),
        }),
      ).rejects.toBeInstanceOf(DerivedSourceNotFoundError);
      await expect(
        forkThreadAgent(fixture.deps, {
          id: crypto.randomUUID(),
          threadId: fixture.source.id,
          userId: crypto.randomUUID(),
          originTurnId: fixture.firstTurn.id,
        }),
      ).rejects.toBeInstanceOf(DerivedSourceNotFoundError);
    });

    it("keeps the source's retained binding and invoked skills after its catalog advances", async () => {
      const fixture = await setupSource();
      fixture.levels.write(
        "user",
        `agents/${fixture.agent.slug}.md`,
        "---\nname: Writer\nmode: primary\n---\n\nAdvanced prompt.",
      );
      await fixture.deps.agentCatalog.savePackages(ids.userId, {
        packages: [{ level: "user", folder: "" }],
      });
      const invoked = {
        name: "story-review",
        packageRevisionId: "p",
        path: "skills/story-review",
        contentDigest: "d",
      };
      await revisions.recordInvokedSkill(fixture.source.id, invoked);
      await fixture.runtime.delivery.enqueueControl({
        projectId: ids.projectId,
        threadId: fixture.source.id as never,
        provenance: { kind: "writer", actorId: ids.userId },
        id: crypto.randomUUID(),
        control: { kind: "write_mode", mode: "draft" },
      });

      const { thread: fork } = await createFork(fixture.source, fixture.deps, {
        originTurnId: fixture.firstTurn.id,
      });
      expect(fork.aiWriteMode).toBe("draft");
      expect((await repos.threads.findById(fixture.source.id as never))?.aiWriteMode).toBe(
        "direct",
      );
      expect(fork.agentDefinitionRevisionId).toBe(fixture.selection.revision.id);
      const binding = await revisions.readThreadBinding(fork.id);
      expect(binding?.revision?.id).toBe(fixture.selection.revision.id);
      expect(binding?.configuration).toEqual(fixture.configuration);
      expect(binding?.invocationOverlay).toEqual(fixture.invocationOverlay);
      expect(binding?.invokedSkills).toEqual({ "story-review": invoked });
    });

    it("copies image decisions through compaction-aware fork cutoffs", async () => {
      const fixture = await setupSource();
      const image = await repos.blocks.create({
        turnId: fixture.firstTurn.id,
        blockType: "media",
        sequence: 0,
        content: {
          type: "media",
          ref: { documentId: crypto.randomUUID(), uri: ".meridian/scratch/fork-history.png" },
          mediaType: "image/png",
          sizeBytes: 5,
          name: "fork-history.png",
        },
        status: "complete",
      });
      await repos.mediaInclusions.set({
        threadId: fixture.source.id,
        blockId: image.id,
        partIndex: 0,
        decisionTurnId: fixture.firstTurn.id,
        included: false,
      });
      const compaction = await repos.turns.create({
        threadId: fixture.source.id,
        prevTurnId: fixture.firstTurn.id,
        role: "compaction",
        origin: "system",
        status: "complete",
        compactionModel: "gpt-5.6-luna",
        metadata: {
          kind: "prompt_epoch_boundary",
          cause: "compaction",
          compactedThrough: { turnId: fixture.firstTurn.id },
          pinnedRequestTurnIds: [fixture.firstTurn.id],
        },
      });
      await repos.mediaInclusions.set({
        threadId: fixture.source.id,
        blockId: image.id,
        partIndex: 0,
        decisionTurnId: compaction.id,
        included: true,
      });

      const beforeCompaction = await createFork(fixture.source, fixture.deps, {
        originTurnId: fixture.firstTurn.id,
      });
      expect(await repos.mediaInclusions.listByThread(beforeCompaction.thread.id)).toEqual([
        {
          threadId: beforeCompaction.thread.id,
          blockId: image.id,
          partIndex: 0,
          decisionTurnId: fixture.firstTurn.id,
          included: false,
        },
      ]);

      const afterCompaction = await createFork(fixture.source, fixture.deps, {
        originTurnId: compaction.id,
      });
      expect(
        (await repos.mediaInclusions.listByThread(afterCompaction.thread.id))
          .map(({ decisionTurnId, included }) => ({ decisionTurnId, included }))
          .sort((left, right) => left.decisionTurnId.localeCompare(right.decisionTurnId)),
      ).toEqual(
        [
          { decisionTurnId: fixture.firstTurn.id, included: false },
          { decisionTurnId: compaction.id, included: true },
        ].sort((left, right) => left.decisionTurnId.localeCompare(right.decisionTurnId)),
      );
      expect(
        (await findThreadMediaInclusions(repos, afterCompaction.thread.id)).find(
          (row) => row.blockId === image.id,
        )?.included,
      ).toBe(true);

      const forkOfFork = await createFork(afterCompaction.thread, fixture.deps, {
        originTurnId: compaction.id,
      });
      expect(
        (await repos.mediaInclusions.listByThread(forkOfFork.thread.id))
          .map(({ decisionTurnId, included }) => ({ decisionTurnId, included }))
          .sort((left, right) => left.decisionTurnId.localeCompare(right.decisionTurnId)),
      ).toEqual(
        [
          { decisionTurnId: fixture.firstTurn.id, included: false },
          { decisionTurnId: compaction.id, included: true },
        ].sort((left, right) => left.decisionTurnId.localeCompare(right.decisionTurnId)),
      );
    });

    it("reuses repeated client IDs by the existing fork row, including after its source is trashed", async () => {
      const fixture = await setupSource();
      const secondTurn = await repos.turns.create({
        threadId: fixture.source.id,
        role: "assistant",
        origin: "assistant",
        status: "complete",
        prevTurnId: fixture.firstTurn.id,
        createdAt: "2026-01-01T00:00:01.000Z",
      });
      const id = crypto.randomUUID();
      const concurrent = await Promise.all([
        createFork(fixture.source, fixture.deps, { id, originTurnId: fixture.firstTurn.id }),
        createFork(fixture.source, fixture.deps, { id, originTurnId: fixture.firstTurn.id }),
      ]);
      expect(concurrent.map((result) => result.thread.id)).toEqual([id, id]);
      expect(concurrent.filter((result) => result.created)).toHaveLength(1);
      await expect(
        createFork(fixture.source, fixture.deps, { id, originTurnId: fixture.firstTurn.id }),
      ).resolves.toMatchObject({ thread: { id }, created: false });
      await expect(
        createFork(fixture.source, fixture.deps, { id, originTurnId: secondTurn.id }),
      ).resolves.toMatchObject({ thread: { id }, created: false });

      const otherSource = await repos.threads.create({
        aiWriteMode: "direct",
        userId: ids.userId,
        projectId: ids.projectId,
        title: "Other source",
      });
      await repos.threadWorks.addMembership(otherSource.id, ids.noWorkId, true, ids.projectId);
      await revisions.bindThread(
        otherSource.id,
        fixture.selection.revision.id,
        fixture.selection.configuration,
        null,
      );
      const otherTurn = await repos.turns.create({
        threadId: otherSource.id,
        role: "assistant",
        origin: "assistant",
        status: "complete",
      });
      await expect(
        createFork(otherSource, fixture.deps, { id, originTurnId: otherTurn.id }),
      ).resolves.toMatchObject({ thread: { id }, created: false });

      const otherOwnerId = crypto.randomUUID();
      await db.insert(schema.users).values({
        id: otherOwnerId,
        externalId: `fork-id-other-owner-${otherOwnerId}`,
        email: `fork-id-other-owner-${otherOwnerId}@test.invalid`,
      });
      await db
        .update(schema.threads)
        .set({ createdByUserId: otherOwnerId })
        .where(eq(schema.threads.id, id));
      await expect(
        createFork(fixture.source, fixture.deps, { id, originTurnId: fixture.firstTurn.id }),
      ).rejects.toMatchObject({
        name: "DerivedThreadConflictError",
        message: "The requested derivation ID is already in use",
      });

      await db
        .update(schema.threads)
        .set({ createdByUserId: fixture.source.userId })
        .where(eq(schema.threads.id, id));
      await db
        .update(schema.threads)
        .set({ deletedAt: new Date() })
        .where(eq(schema.threads.id, fixture.source.id));
      await expect(
        createFork(fixture.source, fixture.deps, { id, originTurnId: fixture.firstTurn.id }),
      ).resolves.toMatchObject({ thread: { id }, created: false });
    });

    it("returns the row when competing sources hit the same ID insert", async () => {
      const fixture = await setupSource();
      const otherSource = await repos.threads.create({
        aiWriteMode: "direct",
        userId: ids.userId,
        projectId: ids.projectId,
        title: "Other source",
      });
      await repos.threadWorks.addMembership(otherSource.id, ids.noWorkId, true, ids.projectId);
      await revisions.bindThread(
        otherSource.id,
        fixture.selection.revision.id,
        fixture.configuration,
        fixture.invocationOverlay,
      );
      const otherTurn = await repos.turns.create({
        threadId: otherSource.id,
        role: "assistant",
        origin: "assistant",
        status: "complete",
      });

      let waitingCreators = 0;
      let announceCreator!: () => void;
      const firstCreating = new Promise<void>((resolve) => {
        announceCreator = resolve;
      });
      let releaseCreators: (() => void) | undefined;
      const bothCreating = new Promise<void>((resolve) => {
        releaseCreators = resolve;
      });
      const threads = {
        ...fixture.deps.threads,
        async createDerivedPrimary(
          input: Parameters<typeof fixture.deps.threads.createDerivedPrimary>[0],
        ) {
          waitingCreators += 1;
          announceCreator();
          if (waitingCreators === 2) releaseCreators?.();
          await bothCreating;
          return fixture.deps.threads.createDerivedPrimary(input);
        },
      };
      const deps = { ...fixture.deps, threads };
      const id = crypto.randomUUID();
      const first = createFork(fixture.source, deps, { id, originTurnId: fixture.firstTurn.id });
      await firstCreating;
      const second = createFork(otherSource, deps, { id, originTurnId: otherTurn.id });
      try {
        await waitForWrite(db, { projects: [ids.projectId] });
      } finally {
        releaseCreators?.();
      }
      const results = await Promise.all([first, second]);

      expect(results.map((result) => result.thread.id)).toEqual([id, id]);
      expect(results.filter((result) => result.created)).toHaveLength(1);
      expect(results.filter((result) => !result.created)).toHaveLength(1);
    });

    it("forks a fork at an inherited turn with the grandsource's exact prefix", async () => {
      const fixture = await setupSource();
      const initialContent = {
        composedSystemPrompt: "Grandsource initial prompt",
        bakedSkillSlugs: [],
        bakedConnections: [],
        bakedTools: [],
      };
      const initialBake = await repos.threads.bakeInitialPrompt(fixture.source.id as never, {
        ...initialContent,
        contentHash: hashPromptBakeContent(initialContent),
      });
      const firstTurnFork = await createFork(fixture.source, fixture.deps, {
        originTurnId: fixture.firstTurn.id,
      });
      expect(firstTurnFork.thread.initialPromptBakeId).toBe(initialBake.bake.id);
      const secondTurn = await repos.turns.create({
        threadId: fixture.source.id,
        role: "assistant",
        origin: "assistant",
        status: "complete",
        prevTurnId: fixture.firstTurn.id,
        createdAt: "2026-01-01T00:00:01.000Z",
      });
      const boundaryContent = {
        composedSystemPrompt: "Grandsource second epoch",
        bakedSkillSlugs: ["updated"],
        bakedConnections: [],
        bakedTools: [],
      };
      const boundaryBake = await repos.promptBakes.create({
        ownerThreadId: fixture.source.id as never,
        ...boundaryContent,
        contentHash: hashPromptBakeContent(boundaryContent),
      });
      await repos.turns.updateStatus(secondTurn.id, {
        status: "complete",
        promptBakeId: boundaryBake.id,
      });
      const firstFork = await createFork(fixture.source, fixture.deps, {
        originTurnId: secondTurn.id,
      });
      expect(firstFork.thread.initialPromptBakeId).toBe(boundaryBake.id);
      expect(firstFork.thread.initialPromptBakeId).not.toBe(initialBake.bake.id);
      await repos.turns.create({
        threadId: firstFork.thread.id as never,
        role: "user",
        origin: "writer",
        status: "complete",
        prevTurnId: (await turnGraph(repos.turns).listByThread(firstFork.thread.id as never)).at(-1)
          ?.id as never,
        createdAt: "2026-01-01T00:05:00.000Z",
      });
      const forkEpochContent = {
        composedSystemPrompt: "First fork's later epoch",
        bakedSkillSlugs: ["later"],
        bakedConnections: [],
        bakedTools: [],
      };
      const forkEpoch = await repos.promptBakes.create({
        ownerThreadId: firstFork.thread.id as never,
        ...forkEpochContent,
        contentHash: hashPromptBakeContent(forkEpochContent),
      });
      await repos.turns.create({
        threadId: firstFork.thread.id as never,
        role: "system",
        origin: "system",
        status: "complete",
        promptBakeId: forkEpoch.id,
        prevTurnId: (await turnGraph(repos.turns).listByThread(firstFork.thread.id as never)).at(-1)
          ?.id as never,
      });
      const inheritedFork = await createFork(firstFork.thread, fixture.deps, {
        originTurnId: secondTurn.id,
      });
      expect(inheritedFork.thread.initialPromptBakeId).toBe(boundaryBake.id);
      const forkEvents = (await db.select().from(schema.eventJournal)).filter(
        (entry) => entry.threadId === firstFork.thread.id && entry.eventType === "agent.fork",
      );
      expect(forkEvents.map((entry) => entry.payload)).toContainEqual(
        expect.objectContaining({
          type: "agent.fork",
          sourceThreadId: firstFork.thread.id,
          targetThreadId: inheritedFork.thread.id,
          originTurnId: secondTurn.id,
        }),
      );
      const directFork = await createFork(fixture.source, fixture.deps, {
        originTurnId: secondTurn.id,
      });

      expect(inheritedFork.thread.originTurnId).toBe(secondTurn.id);
      expect(
        (await repos.turns.findById(inheritedFork.thread.originTurnId as never))?.threadId,
      ).toBe(fixture.source.id);
      const load = async (thread: typeof inheritedFork.thread) => {
        const { loadThreadConversationContext } = await import("../index.js");
        const context = await loadThreadConversationContext(
          { threads: repos.threads, turns: repos.turns, blocks: repos.blocks },
          thread,
        );
        return {
          turns: context.turns.map(({ role, origin, status }) => ({ role, origin, status })),
          blocks: context.blocks.map(({ blockType, textContent, content }) => ({
            blockType,
            textContent,
            content,
          })),
        };
      };
      await expect(load(inheritedFork.thread)).resolves.toEqual(await load(directFork.thread));
    });

    it("refuses a streaming selection", async () => {
      const fixture = await setupSource();
      const runningTurn = await repos.turns.create({
        threadId: fixture.source.id,
        role: "assistant",
        origin: "assistant",
        status: "streaming",
        prevTurnId: fixture.firstTurn.id,
        createdAt: "2026-01-01T00:00:01.000Z",
      });

      await expect(
        createFork(fixture.source, fixture.deps, { originTurnId: runningTurn.id }),
      ).rejects.toMatchObject({
        name: "ForkCutoffError",
        code: "unsettled_history",
      });
    });

    it("refuses a queued writer turn after a streaming reply", async () => {
      const fixture = await setupSource();
      const assistant = await repos.turns.create({
        threadId: fixture.source.id,
        role: "assistant",
        origin: "assistant",
        status: "streaming",
        prevTurnId: fixture.firstTurn.id,
        createdAt: "2026-01-01T00:00:01.000Z",
      });
      const queuedWriter = await repos.turns.create({
        threadId: fixture.source.id,
        role: "user",
        origin: "writer",
        status: "complete",
        prevTurnId: assistant.id,
        createdAt: "2026-01-01T00:00:02.000Z",
      });

      await expect(
        createFork(fixture.source, fixture.deps, { originTurnId: queuedWriter.id }),
      ).rejects.toMatchObject({
        name: "ForkCutoffError",
        code: "unsettled_history",
      });
    });

    it("refuses turn roles that do not offer the requested action", async () => {
      const fixture = await setupSource();
      const writer = await repos.turns.create({
        threadId: fixture.source.id,
        role: "user",
        origin: "writer",
        status: "complete",
        prevTurnId: fixture.firstTurn.id,
      });
      await expect(
        createFork(fixture.source, fixture.deps, { originTurnId: writer.id }),
      ).rejects.toMatchObject({ code: "turn_not_actionable" });

      const compaction = await repos.turns.create({
        threadId: fixture.source.id,
        role: "compaction",
        origin: "system",
        status: "complete",
        compactionModel: "gpt-5.6-luna",
        prevTurnId: writer.id,
      });
      await expect(
        handoffThreadAgent(
          {
            ...fixture.deps,
            handoffBriefs: {
              async hold() {
                return {
                  async release() {},
                  onLost() {
                    return () => undefined;
                  },
                };
              },
              launchAfterCommit() {},
            },
          },
          {
            overrides: NO_OVERRIDES,
            id: crypto.randomUUID(),
            threadId: fixture.source.id,
            userId: ids.userId,
            originTurnId: compaction.id,
            agentSelection: fixture.agent.selection,
          },
        ),
      ).rejects.toMatchObject({ code: "turn_not_actionable" });
    });

    it("keeps a delivered writer row as the handoff cutoff while the source reply streams", async () => {
      const fixture = await setupSource();
      const selected = await repos.turns.create({
        threadId: fixture.source.id,
        role: "user",
        origin: "writer",
        status: "complete",
        prevTurnId: fixture.firstTurn.id,
      });
      const selectedText = "What should happen at the jade gate?";
      await repos.blocks.create({
        turnId: selected.id,
        blockType: "text",
        sequence: 0,
        content: selectedText,
        textContent: selectedText,
        status: "complete",
      });
      const assistant = await repos.turns.create({
        threadId: fixture.source.id,
        role: "assistant",
        origin: "assistant",
        status: "streaming",
        prevTurnId: selected.id,
      });
      const launchRequests: Array<{ threadId: string; seedTurnId: string }> = [];
      const { thread: handoff } = await handoffThreadAgent(
        {
          ...fixture.deps,
          handoffBriefs: {
            async hold() {
              return {
                async release() {},
                onLost() {
                  return () => undefined;
                },
              };
            },
            launchAfterCommit(input) {
              launchRequests.push({ threadId: input.threadId, seedTurnId: input.seedTurnId });
            },
          },
        },
        {
          overrides: NO_OVERRIDES,
          id: crypto.randomUUID(),
          threadId: fixture.source.id,
          userId: ids.userId,
          originTurnId: selected.id,
          agentSelection: fixture.agent.selection,
        },
      );
      const seed = (await listLocalConversationTurns(repos, handoff.id))[0];

      expect(assistant.status).toBe("streaming");
      expect(handoff.originTurnId).toBe(selected.id);
      expect(seed?.metadata).toMatchObject({ cutoffTurnId: selected.id });
      expect(seed.status).toBe("pending");
      expect(launchRequests).toEqual([{ threadId: handoff.id, seedTurnId: seed.id }]);

      const model: import("@meridian-flow/runtime/gateway").ModelInfo = {
        id: "gpt-5.6-luna",
        provider: "openai",
        tokenizer: "o200k" as const,
        displayName: "Handoff test model",
        contextWindow: 100_000,
        maxOutputTokens: 4_096,
        promptCache: { kind: "explicit" as const, shortTtlSeconds: 60, longTtlSeconds: 60 },
        reasoning: { efforts: ["low", "medium", "high", "max"] },
        wire: "openai",
        inputModalities: ["text"],
      };
      const summaryRequests: import("@meridian-flow/runtime/gateway").GenerateRequest[] = [];
      const gateway: import("@meridian-flow/runtime/gateway").Gateway = {
        getDefaultModel: () => model.id,
        listModels: () => [model],
        async *stream(request) {
          summaryRequests.push(request);
          yield {
            type: "end",
            result: {
              content: [
                { type: "text", text: "The writer is deciding what to do at the jade gate." },
              ],
              toolCalls: [],
              finishReason: "end_turn",
              usage: { inputTokens: 10, outputTokens: 10 },
              model: model.id,
              provider: model.provider,
            },
          };
        },
      };
      const runtime = createRuntimeHarness(db, {
        repos,
        eventWriter,
        gateway,
        boundThreads: () => [fixture.source.id],
      });
      const summarizer = createConversationSummarizer({
        keepOpenInstructions: keepOpenInstructions(numberedView),
        gateway,
        modelCall: runtime.deps.modelCall,
        eventSink: runtime.deps.eventSink,
        async prefixCacheStateFor() {
          return { state: "warm", reason: "reusable_prefix" };
        },
        modelRequestDebug: runtime.deps.modelRequestDebug,
        toolRegistry: runtime.deps.toolRegistry,
        compactionPolicyFor: runtime.deps.compactionPolicyFor,
        config: { model: model.id },
      });
      const brief = await generateHandoffBrief(
        { ...runtime.deps, summarizer },
        handoff,
        seed,
        new AbortController().signal,
        "writer_credits",
      );
      const request = summaryRequests[0];
      expect(brief.outcome.kind).toBe("complete");
      expect(JSON.stringify(request?.messages.at(-2))).toContain(selectedText);
      expect(JSON.stringify(request?.messages.at(-1))).toContain(
        "is the open request to report; do not answer it.",
      );
    });

    it("returns an idempotent handoff before trying to take its destination claim", async () => {
      const fixture = await setupSource();
      const id = crypto.randomUUID();
      let holds = 0;
      const handoffBriefs = {
        async hold() {
          holds += 1;
          return {
            async release() {},
            onLost() {
              return () => undefined;
            },
          };
        },
        launchAfterCommit() {},
      };
      const input = {
        id,
        threadId: fixture.source.id,
        userId: ids.userId,
        originTurnId: fixture.firstTurn.id,
        agentSelection: fixture.agent.selection,
        overrides: NO_OVERRIDES,
      };

      const first = await handoffThreadAgent({ ...fixture.deps, handoffBriefs }, input);
      const replay = await handoffThreadAgent(
        {
          ...fixture.deps,
          handoffBriefs: {
            async hold() {
              throw new Error("Replay must not acquire a claim");
            },
            launchAfterCommit() {},
          },
        },
        input,
      );

      expect(first.created).toBe(true);
      expect(replay).toMatchObject({ thread: { id: first.thread.id }, created: false });
      expect(holds).toBe(1);
    });

    it("refuses an unclaimed destination without creating it", async () => {
      const fixture = await setupSource();
      const id = crypto.randomUUID();

      await expect(
        handoffThreadAgent(
          {
            ...fixture.deps,
            handoffBriefs: {
              async hold() {
                return null;
              },
              launchAfterCommit() {},
            },
          },
          {
            overrides: NO_OVERRIDES,
            id,
            threadId: fixture.source.id,
            userId: ids.userId,
            originTurnId: fixture.firstTurn.id,
            agentSelection: fixture.agent.selection,
          },
        ),
      ).rejects.toBeInstanceOf(HandoffInProgressError);
      expect(await repos.threads.findByIdIncludingDeleted(id as never)).toBeNull();
    });

    it("holds the destination claim before creating S so a racing wake cannot repair it", async () => {
      const fixture = await setupSource();
      const { createDrizzleRunClaim } = await import("../../runtime/adapters/drizzle-run-claim.js");
      const runClaim = createDrizzleRunClaim(db, { holderId: "handoff-first" });
      const racingRunClaim = createDrizzleRunClaim(db, { holderId: "handoff-racing-run" });
      const destinationId = crypto.randomUUID();
      let racingLease: Awaited<ReturnType<typeof runClaim.startExecution>> = null;
      const transferredClaims: Array<{ release(): Promise<void> }> = [];
      const threads = {
        ...fixture.deps.threads,
        async createDerivedPrimary(
          input: Parameters<typeof repos.threads.createDerivedPrimary>[0],
        ) {
          racingLease = await racingRunClaim.startExecution(
            destinationId as never,
            "racing-wake",
            async () => {},
          );
          return fixture.deps.threads.createDerivedPrimary(input);
        },
      };

      try {
        const result = await handoffThreadAgent(
          {
            ...fixture.deps,
            threads,
            handoffBriefs: {
              hold: (threadId) => runClaim.hold(threadId),
              launchAfterCommit({ claim }) {
                transferredClaims.push(claim);
              },
            },
          },
          {
            overrides: NO_OVERRIDES,
            id: destinationId,
            threadId: fixture.source.id,
            userId: ids.userId,
            originTurnId: fixture.firstTurn.id,
            agentSelection: fixture.agent.selection,
          },
        );

        expect(result.created).toBe(true);
        expect(racingLease).toBeNull();
        expect(await listLocalConversationTurns(repos, result.thread.id)).toMatchObject([
          { role: "system", status: "pending" },
        ]);
        expect(
          await racingRunClaim.startExecution(
            result.thread.id,
            "after-create-wake",
            async () => {},
          ),
        ).toBeNull();
      } finally {
        await transferredClaims[0]?.release();
      }
    });

    it("releases the destination claim when creation rolls back", async () => {
      const fixture = await setupSource();
      const id = crypto.randomUUID();
      let released = 0;
      await expect(
        handoffThreadAgent(
          {
            ...fixture.deps,
            eventWriter: {
              ...fixture.deps.eventWriter,
              async appendEvent() {
                throw new Error("forced seed event failure");
              },
            },
            handoffBriefs: {
              async hold() {
                return {
                  async release() {
                    released += 1;
                  },
                  onLost() {
                    return () => undefined;
                  },
                };
              },
              launchAfterCommit() {},
            },
          },
          {
            overrides: NO_OVERRIDES,
            id,
            threadId: fixture.source.id,
            userId: ids.userId,
            originTurnId: fixture.firstTurn.id,
            agentSelection: fixture.agent.selection,
          },
        ),
      ).rejects.toThrow("forced seed event failure");
      expect(released).toBe(1);
      expect(await repos.threads.findByIdIncludingDeleted(id as never)).toBeNull();
    });

    it.each(["cancelled", "error"] as const)(
      "accepts a %s turn as a settled cutoff",
      async (status) => {
        const fixture = await setupSource();
        const settledTurn = await repos.turns.create({
          threadId: fixture.source.id,
          role: "assistant",
          origin: "assistant",
          status,
          prevTurnId: fixture.firstTurn.id,
        });

        const { thread: fork } = await createFork(fixture.source, fixture.deps, {
          originTurnId: settledTurn.id,
        });

        expect(fork.originTurnId).toBe(settledTurn.id);
      },
    );

    it("rejects a selection whose prefix has no settled turns", async () => {
      const fixture = await setupSource();
      await repos.turns.updateStatus(fixture.firstTurn.id, { status: "streaming" });

      await expect(
        createFork(fixture.source, fixture.deps, { originTurnId: fixture.firstTurn.id }),
      ).rejects.toMatchObject({
        name: "ForkCutoffError",
        code: "unsettled_history",
      });
    });

    it("rejects deleting a referenced turn and generically resets its full thread graph", async () => {
      const fixture = await setupSource();
      const fork = await createFork(fixture.source, fixture.deps, {
        originTurnId: fixture.firstTurn.id,
      });
      const child = await repos.threads.createSubagent({
        aiWriteMode: "direct",
        userId: ids.userId,
        projectId: ids.projectId,
        parentThreadId: fixture.source.id as never,
        rootThreadId: fixture.source.id as never,
        originTurnId: fixture.firstTurn.id,
        spawnDepth: 1,
      });

      await expect(
        db.transaction((tx) =>
          tx.delete(schema.turns).where(eq(schema.turns.id, fixture.firstTurn.id)),
        ),
      ).rejects.toMatchObject({
        cause: { constraint_name: "threads_origin_turn_id_turns_id_fk" },
      });
      expect(await repos.turns.findById(fixture.firstTurn.id)).not.toBeNull();

      await deleteDrizzleRows(db, [schema.turns]);

      expect(await repos.threads.findByIdIncludingDeleted(fixture.source.id as never)).toBeNull();
      expect(await repos.threads.findByIdIncludingDeleted(fork.thread.id as never)).toBeNull();
      expect(await repos.threads.findByIdIncludingDeleted(child.id as never)).toBeNull();
    });
  });
