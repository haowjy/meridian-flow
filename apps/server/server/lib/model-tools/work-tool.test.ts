import { numberedView } from "@meridian/agent-edit";
import { describe, expect, it } from "vitest";
import { createCoreToolRegistrations } from "../../domains/runtime/tools/core-tools.js";
import { createToolExecutor } from "../../domains/runtime/tools/tool-executor.js";
import { createToolRegistry } from "../../domains/runtime/tools/tool-registry.js";
import { createWorkHandler } from "./work-tool.js";

type Placement = { workId: string | null; draftId: string | null };

const works: Record<string, unknown> = {
  w1: { id: "w1", handle: "w1", name: "Act 1", isNoWork: false, archivedAt: null },
  w2: { id: "w2", handle: "w2", name: "Act 2", isNoWork: false, archivedAt: null },
};
const draft = (id: string, number: number) => ({
  id,
  number,
  name: null,
  pendingDocumentCount: 0,
  pendingFolderCount: 0,
});

function harness(opts: {
  chat: Placement;
  setPlacement: (selection: Record<string, unknown>) => unknown;
  listDrafts?: () => Promise<unknown[]>;
  resolve?: unknown;
}) {
  const deps = {
    threads: {
      findById: async () => ({
        id: "t1",
        projectId: "p1",
        userId: "u1",
        workId: opts.chat.workId,
        draftId: opts.chat.draftId,
      }),
    },
    readChainPermission: async () => "edit",
    works: { findById: async (id: string) => works[id] ?? null, findByHandle: async () => null },
    drafts: { workDrafts: { list: opts.listDrafts ?? (async () => [draft("d1", 1)]) } },
    threadWorks: { setPlacement: async (_t: string, _p: string, s: never) => opts.setPlacement(s) },
    resolveDraftReference: async () => opts.resolve,
    contextPorts: {
      chatFiles: { unknownWork: async (_p: string, h: string) => `Unknown Work ${h}.` },
    },
  } as never;
  const handler = createWorkHandler(deps);
  const registrations = createCoreToolRegistrations(numberedView, {
    read: async () => null,
    write: async () => null,
    work: handler,
    ls: async () => null,
    comment: async () => "",
    grep: async () => null,
    bash: async () => null,
  });
  const executor = createToolExecutor(createToolRegistry({ registrations }));
  return (args: Record<string, unknown>, binding: Placement & { workId: string }) =>
    executor.executeTool(
      { id: "c1", name: "work", arguments: args },
      {
        threadId: "t1" as never,
        turnId: "turn1" as never,
        agentSlug: null,
        workBinding: binding,
        continuesInRun: true,
      },
    );
}

const created = () => ({
  workId: "w1",
  draftId: "d1",
  previousWorkId: "w1",
  reached: true,
  binding: { workId: "w1", draftId: "d1" },
  draft: draft("d1", 1),
});

describe("work tool: retarget comes from the settled placement", () => {
  it("failing draft-list read after the commit still carries the change", async () => {
    const run = harness({
      chat: { workId: "w1", draftId: null },
      setPlacement: () => created(),
      listDrafts: async () => {
        throw new Error("db down");
      },
      resolve: { kind: "fresh", intent: { kind: "fresh" }, currentLabel: null },
    });
    const r = await run({ command: "write_into", target: "new" }, { workId: "w1", draftId: null });
    expect(r.metadata?.targetChangedTo).toBe("a draft");
  });

  it("failed switch after the writer's mid-reply pick doesn't retarget", async () => {
    // Reply pinned to Auto-apply on w1; writer picked Draft 1; AI asks for unknown w999.
    const run = harness({
      chat: { workId: "w1", draftId: "d1" },
      setPlacement: () => ({
        workId: "w1",
        draftId: "d1",
        previousWorkId: "w1",
        reached: false,
        binding: { workId: "w1", draftId: "d1" },
      }),
    });
    const r = await run({ command: "switch", work: "w999" }, { workId: "w1", draftId: null });
    expect(r.metadata?.targetChangedTo).toBeUndefined();
    expect(r.isError).toBe(true);
  });

  it("restoring this reply's original target says this reply already writes there", async () => {
    // Reply pinned to Auto-apply; writer picked Draft 1; AI asks for Auto-apply.
    const run = harness({
      chat: { workId: "w1", draftId: "d1" },
      setPlacement: () => ({
        workId: "w1",
        draftId: null,
        previousWorkId: "w1",
        reached: true,
        binding: { workId: "w1", draftId: null },
      }),
      resolve: { kind: "auto" },
    });
    const r = await run({ command: "write_into", target: "auto" }, { workId: "w1", draftId: null });
    expect(r.metadata?.targetChangedTo).toBeUndefined();
    expect(JSON.stringify(r.content)).toContain("This reply already writes there.");
  });
});
