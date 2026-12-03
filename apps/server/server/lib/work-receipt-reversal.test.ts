import type { WorkId } from "@meridian/contracts/runtime";
import type { WorkReceipt } from "@meridian/contracts/works";
import { describe, expect, it } from "vitest";
import { createInMemoryWorkRepository } from "../domains/projects/index.js";
import { getTurnReceiptChip } from "./work-receipt-reversal.js";

const THREAD_ID = "thread-1" as never;
const TURN_ID = "turn-1" as never;

function harness(receipts: WorkReceipt[]) {
  const works = createInMemoryWorkRepository();
  return {
    works,
    deps: {
      works,
      turns: { findById: async () => ({ id: TURN_ID, threadId: THREAD_ID }) as never },
      threads: {
        findById: async () =>
          ({
            id: THREAD_ID,
            userId: "user-1",
            projectId: "project-1",
            kind: "primary",
          }) as never,
      },
      documentSync: { getDocumentAndTreeChip: async () => null },
      blocks: {
        listByTurn: async () =>
          receipts.map((workReceipt) => ({
            content: { metadata: { workReceipt } },
          })) as never,
      },
    },
  };
}

function state(name: string, status: "active" | "archived" = "active") {
  return {
    name,
    goal: null,
    status: null,
    archived: status === "archived",
  } as const;
}

describe("Work receipt chip", () => {
  it("keeps changed-false receipts out of reversal planning", async () => {
    const h = harness([]);
    const work = await h.works.create({ projectId: "project-1", name: "Arc" });
    const receipt: WorkReceipt = {
      ...updateReceipt(work.id, "Arc", "Arc"),
      changed: false,
      inverse: null,
    };
    Object.assign(h.deps.blocks, {
      listByTurn: async () => [{ content: { metadata: { workReceipt: receipt } } }] as never,
    });
    await expect(
      getTurnReceiptChip(h.deps, { threadId: THREAD_ID, turnId: TURN_ID }),
    ).resolves.toBeNull();
  });

  it("does not offer Undo after an external Work update", async () => {
    const h = harness([]);
    const work = await h.works.create({ projectId: "project-1", name: "A" });
    await h.works.update(work.id, { name: "C" }, work.projectId);
    const receipts = [updateReceipt(work.id, "A", "B"), updateReceipt(work.id, "B", "C")];
    Object.assign(h.deps.blocks, {
      listByTurn: async () =>
        receipts.map((workReceipt) => ({ content: { metadata: { workReceipt } } })) as never,
    });

    await expect(
      getTurnReceiptChip(h.deps, { threadId: THREAD_ID, turnId: TURN_ID }),
    ).resolves.toMatchObject({ control: "undo" });
    await h.works.update(work.id, { name: "D" }, work.projectId);
  });
});

function updateReceipt(workId: WorkId, before: string, after: string): WorkReceipt {
  return {
    operation: "update",
    changed: true,
    workId,
    workName: after,
    before: state(before),
    after: state(after),
    inverse: { command: "update", workId, state: state(before) },
  };
}
