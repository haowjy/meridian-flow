import { numberedView } from "@meridian/agent-edit";
import type { WriteOutcome } from "@meridian/agent-edit/integration";
import type { LinkView } from "@meridian/contracts";
import type { UserMessageBlock } from "@meridian/contracts/protocol";
import type { ProjectId, ThreadId, TurnId, UserId } from "@meridian/contracts/runtime";
import { type ToolContentPart, toolContentText } from "@meridian/contracts/threads";
import { projects } from "@meridian/database/schema";
import type { SpelledLinkFact } from "@meridian/markup/links";
import type { GenerateResult } from "@meridian-flow/runtime/gateway";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { createDrizzleModelEvidence } from "../../domains/collab/adapters/drizzle-model-evidence.js";
import { ContextFS } from "../../domains/context/adapters/context-fs/context-fs.js";
import { createContextPortRouter } from "../../domains/context/context/router.js";
import { emptyOwnerLookup } from "../../domains/context/owner-lookup.js";
import type {
  ContextDocument,
  ContextDocumentStore,
} from "../../domains/context/ports/context-document-store.js";
import { createDrizzleProjectWorkAuthorityResolver } from "../../domains/projects/index.js";
import { createProjectWorkRepositoriesForTest } from "../../domains/projects/test-support/project-repository.js";
import {
  createInspectionToolRegistrations,
  createToolExecutor,
  createToolRegistry,
  type ToolRegistration,
  type ToolRegistry,
} from "../../domains/runtime/index.js";
import { admitted } from "../../domains/runtime/loop/__tests__/media-test-support.js";
import { runtimeScenario } from "../../domains/runtime/loop/__tests__/runtime-harness.js";
import { scriptedGateway } from "../../domains/runtime/loop/__tests__/test-gateway.js";
import type { ReferenceReader } from "../../domains/runtime/loop/reference-context.js";
import { dispatchToolCall } from "../../domains/runtime/loop/tool-dispatch.js";
import { createWorkContextReader } from "../../domains/runtime/loop/work-context.js";
import { createDrizzleTopPrimaryChatResolver } from "../../domains/threads/index.js";
import type { PathResolution } from "../../domains/tree/tree-view.js";
import type { ResultEvidence } from "../../shared/model-evidence.js";
import { useCommittedThreadDatabase } from "../../test-support/drizzle-reset.js";
import { seedThreadProject } from "../../test-support/thread-fixtures.js";
import { createDrizzleRepositoriesForTest } from "../../test-support/thread-repositories.js";
import { treeSeeder } from "../../test-support/tree-seed.js";
import { createModelToolRegistrations, createReferenceReader } from "./index.js";
import { showingOf } from "./shown-link-capture.js";
import type { ToolWiringDeps } from "./tool-context.js";

const db = useCommittedThreadDatabase();

const PROJECT = crypto.randomUUID() as ProjectId;
const USER = crypto.randomUUID() as UserId;
const SOURCE = crypto.randomUUID();
const TARGET = crypto.randomUUID();
const HIDDEN = crypto.randomUUID();
const DRAFT_ID = crypto.randomUUID();
const DRAFT: LinkView = { kind: "draft", draftId: DRAFT_ID };
const TARGET_URI = "~/.meridian/target";

const fact = (n: number): SpelledLinkFact => ({
  ref: `doc:${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`,
  address: `~/.meridian/target-${n}`,
});

function success(
  command: "read" | "insert",
  links: SpelledLinkFact[],
  view: LinkView = { kind: "live" },
  holderUri = "~/.meridian/source",
): WriteOutcome {
  return {
    status: "success",
    command,
    isError: false,
    revision: null,
    result: { command, status: "success" } as never,
    ...(links.length > 0 ? { showing: { holderUri, view, links } } : {}),
  };
}

function readOnlyStore(documents: ContextDocument[]): ContextDocumentStore {
  const found = <T>(node: T | undefined): PathResolution<T> =>
    node ? { kind: "found", node } : { kind: "not_found" };
  const at = (path: string) =>
    documents.find(
      (document) => document.name === path.replace(/^\.meridian\//, "").replace(/\/$/, ""),
    );
  return {
    transaction: (operation) => operation(),
    listId: async () => "source",
    existingTreeListId: async () => "source",
    resolveDocumentAt: async (_view, path) => found(at(path)) as never,
    resolveFolderAt: async (_view, path) =>
      (path === "" ? { kind: "found", node: null } : { kind: "not_found" }) as never,
    findDocumentById: async (_view, id) => {
      const document = documents.find((candidate) => candidate.id === id);
      return document ? { listId: "source", document, path: document.name } : null;
    },
    readSubtree: async () => null,
    listTree: async () => ({ folders: [], documents }),
    listFolders: async () => [],
    listDocuments: async () => documents,
  };
}

const grepEntries = Array.from({ length: 5 }, (_, n) => [`h${n}|needle ${n}`, "x|gap"]).flat();
const grepLinks = grepEntries.map((_, index) => (index % 2 === 0 ? [fact(index / 2)] : []));

const usage = { inputTokens: 1, outputTokens: 1 };
const toolCall = (name: string, input: Record<string, unknown>): GenerateResult => ({
  content: [{ type: "tool_use", toolCallId: `call-${name}`, toolName: name, input }],
  toolCalls: [],
  finishReason: "tool_use",
  usage,
  model: "gpt-5.6-luna",
  provider: "openai",
});
const done: GenerateResult = {
  content: [{ type: "text", text: "Done." }],
  toolCalls: [],
  finishReason: "end_turn",
  usage,
  model: "gpt-5.6-luna",
  provider: "openai",
};

function pausedRead() {
  let release!: () => void;
  let started!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pending = new Promise<void>((resolve) => {
    started = resolve;
  });
  const wait = () => {
    started();
    return released;
  };
  return { release, pending, wait };
}

async function harness(
  options: {
    read?: () => Promise<void>;
    readTimeoutMs?: number;
    grep?: { entries: string[]; links: SpelledLinkFact[][] };
    write?: (context: {
      responseIdentity?: import("@meridian/contracts").ResponseAuthorship;
    }) => Promise<WriteOutcome>;
  } = {},
) {
  const inner = createDrizzleModelEvidence(db);
  const recordedTurns: Array<{ documentId: string; turnId: string }> = [];
  const store: ShownLinkStore = {
    ...inner,
    async resultStored(evidence) {
      await inner.resultStored(evidence);
      for (const showing of evidence.shown)
        recordedTurns.push({ documentId: showing.documentId, turnId: evidence.turnId });
    },
  };
  let plainReads = 0;
  const agentEdit = {
    read: async (_command: unknown, context: { hostRead?: string }) => {
      if (context.hostRead === "nodes") return { ...success("read", [fact(90)]), nodes: [] };
      const n = plainReads++;
      await options.read?.();
      return success("read", [fact(91 + 10 * n)], DRAFT);
    },
    write: async (
      _command: unknown,
      context: { responseIdentity?: import("@meridian/contracts").ResponseAuthorship },
    ) =>
      options.write ? options.write(context) : success("insert", [fact(92)], undefined, TARGET_URI),
  };
  const documentSync = {
    readStoredGrepTexts: async () => new Map(),
    readStoredWordCounts: async () => new Map(),
    readCommentSummaries: async () => ({ fresh: [], staleIds: [] }),
    readEffectiveSearchBlocksMany: async (commands: readonly { documentId: string }[]) =>
      new Map(
        commands.map(({ documentId }) => [
          documentId,
          {
            ok: true,
            value: {
              blocks: (options.grep?.entries ?? grepEntries).map((entry, index) => {
                const body = entry.slice(entry.indexOf("|") + 1);
                return {
                  hash: entry.slice(0, entry.indexOf("|")),
                  body,
                  destinationFree: body,
                  text: body,
                  verbatim: false,
                  links: (options.grep?.links ?? grepLinks)[index] ?? [],
                };
              }),
              revision: "r1",
              locate: (_block: unknown, range: { start: number; end: number }) => range,
              holder: { uri: `~/.meridian/${names[documentId]}`, view: { kind: "live" } },
            },
          },
        ]),
      ),
    refreshDocumentProjection: async () => {},
    drafts: { viewForWork: async () => ({ kind: "live" }) },
    agentEdit: () => agentEdit,
    modelEdits: () => ({
      ...agentEdit,
      catchUp: async () => {},
      run: async (input: {
        owner: { threadId: string; turnId: string };
        effect(owner: null): Promise<{ toolResult: unknown; evidence?: ResultEvidence }>;
      }) => {
        const rendered = await input.effect(null);
        if (rendered.evidence)
          await store.resultStored({
            projectId: PROJECT,
            ...input.owner,
            shown: rendered.evidence.shown,
            frontiers: [],
          });
        return {
          outcome: {
            status: "done",
            result: { status: "edited", toolResult: rendered.toolResult },
          },
        };
      },
    }),
  };
  const names: Record<string, string> = {
    [SOURCE]: "source",
    [TARGET]: "target",
    [HIDDEN]: "hidden",
  };
  const store_ = readOnlyStore(
    [SOURCE, TARGET, HIDDEN].map((id) => ({
      id,
      folderId: null,
      name: names[id] as string,
      extension: "",
      segment: names[id] as string,
      fileType: null,
      filetype: "markdown" as const,
      storageUrl: null,
      mimeType: null,
      sizeBytes: null,
      hasPreview: false,
      updatedAt: new Date(0).toISOString(),
      metadata: null,
    })),
  );
  const repos = createDrizzleRepositoriesForTest(db);
  const { works } = createProjectWorkRepositoriesForTest(db);
  const work = await works.ensureNoWork(PROJECT);
  const deps = {
    documentView: numberedView,
    threads: repos.threads,
    works,
    threadWorks: repos.threadWorks,
    workAuthorityResolver: createDrizzleProjectWorkAuthorityResolver(db),
    readAgentChain: async () => [],
    documentSync,
    shownLinks: store,
    contextPorts: {
      chatFiles: emptyOwnerLookup,
      topPrimaryChats: { resolveTopPrimaryChat: async () => null },
      forWork: () => port,
    },
    fileAccess: {
      authorize: async () => ({ level: "edit", destination: { kind: "live" }, facts: {} }),
      listAccess: async (_principal: unknown, ids: readonly string[]) =>
        new Map(ids.filter((id) => id !== HIDDEN).map((id) => [id, { level: "edit" }])),
    },
  } as unknown as ToolWiringDeps;
  const adapter = new ContextFS({
    placement: { kind: "live" },
    holder: { projectId: PROJECT },
    links: {
      within: async (_holder: unknown, run: (scope: never) => unknown) => run({} as never),
    } as never,
    store: store_,
    writes: {} as never,
    userId: USER,
    scheme: "home",
    documentSync: documentSync as never,
  });
  const port = createContextPortRouter({
    sources: new Map([["home", { adapter, authority: { kind: "contextual" } }]]),
    workAuthorities: new Map(),
  });
  const registrations = createModelToolRegistrations(deps).map(
    (registration): ToolRegistration =>
      registration.definition.type === "function" &&
      registration.definition.name === "read" &&
      options.readTimeoutMs !== undefined
        ? { ...registration, timeoutMs: options.readTimeoutMs }
        : registration,
  );
  return {
    deps,
    work,
    store,
    repos,
    registrations,
    recordedTurns,
    referenceReader: createReferenceReader(deps, { admit: async () => null }),
  };
}

type ShownLinkStore = ReturnType<typeof createDrizzleModelEvidence>;

type Harness = Awaited<ReturnType<typeof harness>>;

type Rig = Awaited<ReturnType<typeof runtimeScenario>>;

const reference = (documentId: string, name: string) => ({
  type: "reference" as const,
  kind: "document" as const,
  text: `@${name}`,
  documentId,
  uri: `~/.meridian/${name}`,
});

async function runTurn(
  h: Harness,
  calls: GenerateResult[],
  control: {
    signal?: AbortSignal;
    pending?: Promise<void>;
    during?: (rig: Rig) => Promise<void>;
    userBlocks?: UserMessageBlock[];
    referenceReader?: ReferenceReader;
    history?: (rig: Rig) => Promise<void>;
  } = {},
) {
  const inspection = {
    repos: undefined as unknown as Rig["repos"],
    registry: undefined as unknown as ToolRegistry,
    statusReader: {} as never,
    tokenizer: async () => "anthropic" as const,
  };
  const toolRegistry = createToolRegistry({
    registrations: [
      ...h.registrations,
      ...(control.history ? createInspectionToolRegistrations(inspection) : []),
    ],
  });
  inspection.registry = toolRegistry;
  const gateway = scriptedGateway({ results: [...calls, done] });
  const rig = await runtimeScenario(db, {
    project: { id: PROJECT, userId: USER },
    gateway,
    toolRegistry,
    toolExecutor: createToolExecutor(toolRegistry, {
      resolveCommand: async () => ({ status: "never" }),
    }),
    documentEvidence: h.store,
    workContext: createWorkContextReader({
      threads: h.deps.threads,
      works: h.deps.works,
      topPrimaryChats: createDrizzleTopPrimaryChatResolver(db),
      readChainPermission: async () => "edit",
    }),
    referenceReader: control.referenceReader ?? h.referenceReader,
  });
  await rig.repos.threadWorks.addMembership(rig.thread.id, h.work.id, true, h.work.projectId);
  inspection.repos = rig.repos;
  await control.history?.(rig);
  let turnId: string | undefined;
  const executed = (async () => {
    const run = await rig.orchestrator.prepare({
      threadId: rig.thread.id,
      userText: "Go.",
      ...(control.userBlocks ? { userBlocks: admitted(control.userBlocks) } : {}),
      ...(control.signal ? { signal: control.signal } : {}),
    });
    turnId = run.executionTurnId;
    return run.execute();
  })().catch((error: unknown) => ({ status: "threw" as const, error }));
  if (control.pending) {
    await control.pending;
    await control.during?.(rig);
  }
  const outcome = await executed;
  const results = (await rig.journal.readAfter(rig.thread.id, 0n))
    .map((entry) => entry.payload)
    .filter((event) => event.type === "tool.result");
  const blocks = await rig.repos.blocks.listByThread(rig.thread.id as ThreadId);
  const turns = await rig.repos.turns.listByThread(rig.thread.id as ThreadId);
  return {
    threadId: rig.thread.id,
    results,
    outcome,
    turnId,
    turns,
    requests: gateway.requests.length,
    referenceBlocks: blocks.filter(
      (block) => (block.content as { type?: string } | null)?.type === "reference",
    ),
  };
}

const failingAt = (h: Harness, uri: string) => {
  const reads: string[] = [];
  const read: ReferenceReader["read"] = async (occurrence, ctx) => {
    if (occurrence.uri === uri) throw new Error("reference read failed");
    reads.push(occurrence.uri);
    return h.referenceReader.read(occurrence, ctx);
  };
  return { read, reads };
};

async function shown(store: ShownLinkStore, threadId: string, documentId: string) {
  return (await store.forDocument(threadId, documentId))
    .map((link) => `${link.ref.slice(4, 12)}@${link.view}`)
    .sort();
}
const HOST_FACTS = /doc:|ahead:|asset:|"showing"|"shown"/;
const expected = (links: SpelledLinkFact[], view = "live") =>
  links.map((link) => `${link.ref.slice(4, 12)}@${view}`).sort();

const rows: Array<{
  name: string;
  act(check: (actual: unknown, what: string) => ReturnType<typeof expect.soft>): Promise<{
    store: ShownLinkStore;
    threadId: string;
    shown: Record<string, string[]>;
  }>;
}> = [
  {
    name: "a read records what it rendered, in the view it was spelled in",
    async act(check) {
      const h = await harness();
      const { threadId, results } = await runTurn(h, [
        toolCall("read", { path: "~/.meridian/source" }),
      ]);
      check(JSON.stringify(results), "read output carries no host facts").not.toMatch(HOST_FACTS);
      return {
        store: h.store,
        threadId,
        shown: { [SOURCE]: expected([fact(91)], `draft:${DRAFT_ID}`), [TARGET]: [] },
      };
    },
  },
  {
    name: "a copy's private source read is never recorded; the write's echo is",
    async act(check) {
      const h = await harness();
      const { threadId, results } = await runTurn(h, [
        toolCall("edit", {
          path: "~/.meridian/target",
          edits: [{ in: "h0", from: { path: "~/.meridian/source" }, position: "after" }],
        }),
      ]);
      check(results, "the write succeeded").toEqual([
        expect.objectContaining({ result: expect.objectContaining({ status: "success" }) }),
      ]);
      check(JSON.stringify(results), "the echo's result carries no host facts").not.toMatch(
        HOST_FACTS,
      );
      return {
        store: h.store,
        threadId,
        shown: { [SOURCE]: [], [TARGET]: expected([fact(92)]) },
      };
    },
  },
  {
    name: "grep records returned passages, not matches past the cap or unauthorized hits",
    async act(check) {
      const h = await harness();
      const { threadId, results } = await runTurn(h, [toolCall("grep", { pattern: "needle" })]);
      check(JSON.stringify(results), "grep output carries no host facts").not.toMatch(HOST_FACTS);
      const passages = expected([fact(0), fact(1), fact(2)]);
      return {
        store: h.store,
        threadId,
        shown: { [SOURCE]: passages, [TARGET]: passages, [HIDDEN]: [] },
      };
    },
  },
  {
    name: "a grep window records neither a link it left out nor one it cut through; verbose shows both",
    async act(check) {
      const filler = "filler ".repeat(100);
      const grep = {
        entries: [
          `h0|needle ${filler}[Secret](~/.meridian/never-shown)`,
          `h1|${"word ".repeat(22)}needle ${"word ".repeat(22)}[Cut through here](~/.meridian/cut) ${filler}`,
        ],
        links: [[fact(80)], [fact(81)]],
      };
      const windowed = await harness({ grep });
      const plain = await runTurn(windowed, [toolCall("grep", { pattern: "needle" })]);
      const output = plain.results
        .map((result) => toolContentText((result as { content: ToolContentPart[] }).content))
        .join("\n");
      check(output, "the left-out link is not in the output").not.toContain("never-shown");
      check(output, "the window cuts into the second link").toContain("[Cut…");
      check(output, "its destination is cut off").not.toContain("~/.meridian/cut)");
      check(await shown(windowed.store, plain.threadId, SOURCE), "windowed").toEqual([]);
      const whole = await harness({ grep });
      const verbose = await runTurn(whole, [
        toolCall("grep", { pattern: "needle", verbose: true }),
      ]);
      return {
        store: whole.store,
        threadId: verbose.threadId,
        shown: { [SOURCE]: expected([fact(80), fact(81)]) },
      };
    },
  },
  {
    name: "the executor keeps a handler's host-only fields out of the persisted result",
    async act(check) {
      const h = await harness();
      const outcome = success("insert", [fact(96)], undefined, TARGET_URI);
      const registry = createToolRegistry({
        registrations: [
          {
            source: "core",
            definition: { type: "function", name: "write", description: "", inputSchema: {} },
            input: z.object({}),
            execution: {
              type: "server",
              handler: async () => ({
                ...outcome,
                evidence: { shown: showingOf(TARGET, outcome) },
              }),
            },
          },
        ],
      });
      const executed = await createToolExecutor(registry).executeTool(
        { id: "call-write", name: "write", arguments: {} },
        { threadId: "thread" as ThreadId, turnId: "turn" as TurnId, agentSlug: null },
      );
      check(JSON.stringify(executed.result), "persisted result").not.toMatch(HOST_FACTS);
      check(executed.evidence?.shown, "evidence still travels beside it").toHaveLength(1);
      return { store: h.store, threadId: "thread", shown: {} };
    },
  },
  {
    name: "a thread_history item quoting an earlier write is never recorded",
    async act(check) {
      const h = await harness();
      const { threadId, results } = await runTurn(h, [toolCall("thread_history", {})], {
        async history({ repos, thread }) {
          const turn = await repos.turns.create({
            threadId: thread.id,
            role: "assistant",
            origin: "assistant",
            status: "complete",
            metadata: null,
          });
          const toolCallId = crypto.randomUUID();
          const input = { path: TARGET_URI, edits: [{ position: "after", newText: "[a](b)" }] };
          await repos.blocks.create({
            turnId: turn.id as TurnId,
            blockType: "tool_use",
            sequence: 0,
            content: { toolCallId, toolName: "edit", input },
          });
          await repos.blocks.create({
            turnId: turn.id as TurnId,
            blockType: "tool_result",
            sequence: 1,
            content: {
              toolCallId,
              toolName: "edit",
              content: [{ type: "text", text: "status: success\n\n[a](~/.meridian/target-1)" }],
              isError: false,
              metadata: {
                documentRevisions: [{ documentId: TARGET, uri: TARGET_URI, revision: "r" }],
              },
            },
          });
        },
      });
      check(
        results.map((result) =>
          toolContentText((result as { content: ToolContentPart[] }).content),
        ),
        "the model got the history quoting the write",
      ).toEqual([expect.stringContaining("target")]);
      return { store: h.store, threadId, shown: { [TARGET]: [] } };
    },
  },
  {
    name: "a read cancelled before it returned is never recorded, even when it finishes later",
    async act(check) {
      const paused = pausedRead();
      const h = await harness({ read: paused.wait });
      const controller = new AbortController();
      const { threadId, results } = await runTurn(
        h,
        [toolCall("read", { path: "~/.meridian/source" })],
        {
          signal: controller.signal,
          pending: paused.pending,
          during: async () => controller.abort(),
        },
      );
      paused.release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      check(results, "no read result was persisted").toEqual([]);
      return { store: h.store, threadId, shown: { [SOURCE]: [] } };
    },
  },
  {
    name: "a read that timed out is never recorded, even when it finishes later",
    async act(check) {
      const paused = pausedRead();
      const h = await harness({ read: paused.wait, readTimeoutMs: 20 });
      const { threadId, results } = await runTurn(h, [
        toolCall("read", { path: "~/.meridian/source" }),
      ]);
      paused.release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      check(
        results.map((result) =>
          toolContentText((result as { content: ToolContentPart[] }).content),
        ),
        "the model got the timeout",
      ).toEqual([expect.stringContaining("timed out")]);
      return { store: h.store, threadId, shown: { [SOURCE]: [] } };
    },
  },
  {
    name: "a result whose persistence fails leaves no evidence",
    async act(check) {
      const h = await harness();
      const thread = await h.repos.threads.create({
        aiWriteMode: "direct",
        projectId: PROJECT,
        userId: USER,
      });
      const turn = await h.repos.turns.create({
        threadId: thread.id,
        role: "assistant",
        origin: "assistant",
        status: "streaming",
        metadata: null,
      });
      const dispatched = await dispatchToolCall(
        {
          toolExecutor: {
            executeTool: async (toolCall: { id: string }) => ({
              toolCallId: toolCall.id,
              content: [{ type: "text", text: "read" }],
              result: {},
              evidence: {
                shown: [
                  {
                    documentId: SOURCE,
                    holderUri: "~/.meridian/source",
                    view: { kind: "live" },
                    links: [fact(93)],
                  },
                ],
              },
            }),
          },
          eventSink: { emit() {} },
          documentEvidence: h.store,
          delivery: {
            storeUnderLease: (_lease: unknown, persist: () => Promise<unknown>) => persist(),
          },
          persistenceDeps: {
            repos: h.repos,
            eventWriter: {
              async appendEvent(_threadId: string, event: { type: string }) {
                if (event.type === "tool.result") throw new Error("journal append failed");
              },
              async appendEvents(_threadId: string, events: { type: string }[]) {
                if (events.some((event) => event.type === "tool.result")) {
                  throw new Error("journal append failed");
                }
                return events.length;
              },
            },
          },
        } as never,
        { id: "call-failed", name: "read", arguments: {} },
        {
          thread,
          responseId: crypto.randomUUID(),
          threadId: thread.id,
          currentTurn: turn,
          allBlocks: [],
          lease: {},
          blockSeqRef: { value: 0 },
          allTurns: [],
          planningBlockIds: [],
          replyMutations: [],
          credited: { ids: new Set(), fingerprints: new Set() },
        } as never,
      ).catch((error: Error) => error.message);
      check(dispatched, "dispatch failed").toBe("journal append failed");
      check(await h.repos.blocks.listByThread(thread.id), "no result persisted").toEqual([]);
      return { store: h.store, threadId: thread.id, shown: { [SOURCE]: [] } };
    },
  },
  {
    name: "an accepted reference read records under the turn whose request shows it",
    async act(check) {
      const h = await harness();
      const run = await runTurn(h, [], {
        userBlocks: [{ type: "text", text: "Go " }, reference(SOURCE, "source")],
      });
      check(run.outcome.status, "the run completed").toBe("complete");
      check(h.recordedTurns, "recorded under the run's turn").toEqual([
        { documentId: SOURCE, turnId: run.turnId },
      ]);
      check(JSON.stringify(run.referenceBlocks), "the read is saved").toContain("success");
      check(JSON.stringify(run.referenceBlocks), "no host facts in the block").not.toContain(
        "doc:",
      );
      return {
        store: h.store,
        threadId: run.threadId,
        shown: { [SOURCE]: expected([fact(91)], `draft:${DRAFT_ID}`) },
      };
    },
  },
  {
    name: "a later reference failing keeps the earlier reference's read from becoming evidence",
    async act(check) {
      const h = await harness();
      const reader = failingAt(h, "~/.meridian/target");
      const run = await runTurn(h, [], {
        userBlocks: [reference(SOURCE, "source"), reference(TARGET, "target")],
        referenceReader: reader,
      });
      check(reader.reads, "the first reference was read").toEqual(["~/.meridian/source"]);
      check(run.outcome.status, "the run failed").toBe("error");
      check(run.requests, "the model was never asked").toBe(0);
      check(JSON.stringify(run.referenceBlocks), "no read saved").not.toContain("success");
      return { store: h.store, threadId: run.threadId, shown: { [SOURCE]: [], [TARGET]: [] } };
    },
  },
  {
    name: "a reference read cancelled during preparation is never recorded, even when it finishes",
    async act(check) {
      const paused = pausedRead();
      const h = await harness({ read: paused.wait });
      const controller = new AbortController();
      const run = await runTurn(h, [], {
        userBlocks: [reference(SOURCE, "source")],
        signal: controller.signal,
        pending: paused.pending,
        during: async () => {
          controller.abort();
          paused.release();
        },
      });
      check(run.requests, "the model was never asked").toBe(0);
      return { store: h.store, threadId: run.threadId, shown: { [SOURCE]: [] } };
    },
  },
  {
    name: "a preparation retried after its selection changed records only the attempt it commits",
    async act(check) {
      const paused = pausedRead();
      const h = await harness({ read: paused.wait });
      let reads = 0;
      const run = await runTurn(h, [], {
        userBlocks: [reference(SOURCE, "source")],
        pending: paused.pending,
        referenceReader: {
          read: (occurrence, ctx) => {
            reads++;
            return h.referenceReader.read(occurrence, ctx);
          },
        },
        during: async (rig) => {
          await rig.send(rig.thread.id, "One more thing.");
          paused.release();
        },
      });
      check(run.outcome.status, "the run completed").toBe("complete");
      check(reads, "the first attempt read the reference").toBe(1);
      check(JSON.stringify(run.referenceBlocks), "its read was discarded").not.toContain("success");
      return { store: h.store, threadId: run.threadId, shown: { [SOURCE]: [] } };
    },
  },
  {
    name: "a reference adopted mid-run records under the successor turn that shows it",
    async act(check) {
      const paused = pausedRead();
      const h = await harness({ read: paused.wait });
      const run = await runTurn(h, [toolCall("read", { path: "~/.meridian/source" })], {
        pending: paused.pending,
        during: async (rig) => {
          await rig.send(rig.thread.id, "Also this", {
            blocks: [{ type: "text", text: "Also " }, reference(TARGET, "target")],
          });
          paused.release();
        },
      });
      check(run.outcome.status, "the run completed").toBe("complete");
      const successor = run.turns.filter((turn) => turn.role === "assistant").at(-1);
      check(
        h.recordedTurns.filter((row) => row.documentId === TARGET),
        "recorded under the successor",
      ).toEqual([{ documentId: TARGET, turnId: successor?.id }]);
      check(successor?.id, "a successor was reserved").not.toBe(run.turnId);
      return {
        store: h.store,
        threadId: run.threadId,
        shown: { [TARGET]: expected([fact(101)], `draft:${DRAFT_ID}`) },
      };
    },
  },
  {
    name: "a mid-run adoption whose reference fails records none of its reads",
    async act(check) {
      const paused = pausedRead();
      const h = await harness({ read: paused.wait });
      const reader = failingAt(h, "~/.meridian/hidden");
      const run = await runTurn(h, [toolCall("read", { path: "~/.meridian/source" })], {
        pending: paused.pending,
        referenceReader: reader,
        during: async (rig) => {
          await rig.send(rig.thread.id, "Also these", {
            blocks: [reference(TARGET, "target"), reference(HIDDEN, "hidden")],
          });
          paused.release();
        },
      });
      check(reader.reads, "the first adopted reference was read").toEqual(["~/.meridian/target"]);
      check(JSON.stringify(run.referenceBlocks), "no adopted read saved").not.toContain("success");
      return { store: h.store, threadId: run.threadId, shown: { [TARGET]: [] } };
    },
  },
];

describe("shown-link capture", () => {
  it("E-2: only results the model was shown become evidence", async () => {
    await seedThreadProject(db, USER, PROJECT);
    const [space] = await db
      .select({ id: projects.treeListId })
      .from(projects)
      .where(eq(projects.id, PROJECT));
    const sourceId = space.id;

    for (const [id, name] of [
      [SOURCE, "source"],
      [TARGET, "target"],
      [HIDDEN, "hidden"],
    ] as const) {
      await treeSeeder(db).document(sourceId, `kb/${name}`, { id });
    }
    for (const row of rows) {
      const check = (actual: unknown, what: string) => expect.soft(actual, `${row.name}: ${what}`);
      try {
        const { store, threadId, shown: want } = await row.act(check);
        for (const [documentId, links] of Object.entries(want)) {
          check(await shown(store, threadId, documentId), `evidence for ${documentId}`).toEqual(
            links,
          );
        }
      } catch (error) {
        check(error, "row threw").toBeUndefined();
      }
    }
  });
});
