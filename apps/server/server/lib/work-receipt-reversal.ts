import type { CommandId, UserId } from "@meridian/contracts";
import {
  isDoneWriteStatus,
  type ReversalOutcome,
  type TurnReceiptChip,
  type WorkReversalResult,
} from "@meridian/contracts/protocol";
import type { ProjectId, ThreadId, TurnId, WorkId } from "@meridian/contracts/runtime";
import type { JsonValue, Thread } from "@meridian/contracts/threads";
import {
  isReversibleWorkReceipt,
  isWorkArchived,
  parseWorkReceipt,
  type Work,
  type WorkReceipt,
  type WorkReceiptInverse,
  type WorkReceiptState,
} from "@meridian/contracts/works";
import {
  runWorkLifecycleCommand,
  setWorkArchived,
  updateWorkTransition,
  type WorkContextNotices,
  type WorkRepository,
} from "../domains/projects/index.js";
import type {
  BlockRepository,
  ThreadRepository,
  TurnRepository,
} from "../domains/threads/index.js";
import { runInDrizzleSavepoint } from "../shared/drizzle-transaction.js";
import { restartsTransaction } from "../shared/tree-owners.js";
import type { AppServices } from "./compose.js";
import { getDb } from "./db.js";

type WorkReceiptReversalDeps = {
  blocks: Pick<BlockRepository, "listByTurn">;
  turns: Pick<TurnRepository, "findById">;
  threads: Pick<ThreadRepository, "findById">;
  works: WorkRepository;
  workContextNotices: Pick<WorkContextNotices, "workChanged">;
  stopThreads: (threadIds: readonly ThreadId[]) => Promise<void>;
  transaction<T>(operation: () => Promise<T>): Promise<T>;
};

export type WorkReceiptReversal = WorkReversalResult & { workId: WorkId };
type ShadowWork = Work & { deleted: boolean };
type ReversibleWorkReceipt = WorkReceipt & { inverse: WorkReceiptInverse };
type WorkFate = "acts" | "taken" | "stayed";
type PlannedStep = {
  receipt: ReversibleWorkReceipt;
  command: WorkReversalResult["command"];
  fate: WorkFate;
  message?: string;
};

// Read and lock the Works the receipts name before any document lock, or the Undo inverts against a Work mutation
export async function reverseTurnCard(
  app: Pick<
    AppServices,
    | "documentSync"
    | "threadRepos"
    | "workRepo"
    | "stopThreads"
    | "contextPorts"
    | "fileAccess"
    | "workAuthorityResolver"
  > & { workContextNotices: Pick<WorkContextNotices, "workChanged"> },
  input: {
    threadId: ThreadId;
    turnId: TurnId;
    userId: UserId;
    commandId: CommandId;
  },
): Promise<ReversalOutcome> {
  const receiptWorkIds = await workReceiptWorkIds(
    {
      blocks: app.threadRepos.blocks,
      turns: app.threadRepos.turns,
      threads: app.threadRepos.threads,
    },
    input,
  );
  const alongsideRun = async (outcome: ReversalOutcome): Promise<ReversalOutcome> =>
    combineWorkReversalOutcome(
      outcome,
      await reverseWorkReceipts(
        {
          blocks: app.threadRepos.blocks,
          turns: app.threadRepos.turns,
          threads: app.threadRepos.threads,
          works: app.workRepo,
          workContextNotices: app.workContextNotices,
          stopThreads: app.stopThreads,
          transaction: (operation) => runInDrizzleSavepoint(getDb(), operation),
        },
        input,
      ),
    );
  return app.documentSync.reverseThreadContext({
    ...input,
    alongside: {
      workIds: receiptWorkIds,
      lockNamespaces: () => app.workRepo.lockRestoreNamespaces(receiptWorkIds),
      run: alongsideRun,
    },
  });
}

async function workReceiptWorkIds(
  deps: Pick<WorkReceiptReversalDeps, "blocks" | "turns" | "threads">,
  input: { threadId: ThreadId; turnId: TurnId },
): Promise<WorkId[]> {
  const context = await reversalContext(deps, input);
  return context ? [...new Set(context.receipts.map(({ workId }) => workId))] : [];
}

export function combineWorkReversalOutcome(
  outcome: ReversalOutcome,
  workReceipts: WorkReceiptReversal[],
): ReversalOutcome {
  if (workReceipts.length === 0) return outcome;
  const works = (status: WorkReceiptReversal["status"]) =>
    workReceipts.filter((result) => result.status === status).length;
  const status = works("failed")
    ? "partial_failure"
    : works("reversed") && !isDoneWriteStatus(outcome.status)
      ? "reversed"
      : outcome.status === "nothing_to_undo"
        ? "expired"
        : outcome.status;
  return { ...outcome, status, workReceipts };
}

export async function reverseWorkReceipts(
  deps: WorkReceiptReversalDeps,
  input: { threadId: ThreadId; turnId: TurnId },
): Promise<WorkReceiptReversal[]> {
  const context = await reversalContext(deps, input);
  if (!context) return [];
  const ordered = [...context.receipts].reverse();
  try {
    return await runWorkLifecycleCommand(deps.transaction, async () => {
      await lockReceiptState(deps, ordered);
      const plan = await planReceipts(deps, ordered, context.thread);
      const applied: WorkReceiptReversal[] = [];
      for (const step of plan) {
        if (step.fate === "acts") await applyStep(deps, step.receipt, context.thread.projectId);
        applied.push(
          result(
            step.receipt,
            context.thread.projectId,
            step.command,
            step.fate === "stayed" ? "unavailable" : "reversed",
            step.message,
          ),
        );
      }
      return applied;
    });
  } catch (error) {
    if (restartsTransaction(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    return ordered.map((receipt) =>
      result(receipt, context.thread.projectId, receipt.inverse.command, "failed", message),
    );
  }
}

export async function getTurnReceiptChip(
  deps: Pick<WorkReceiptReversalDeps, "blocks" | "turns" | "works" | "threads"> & {
    documentSync: Pick<AppServices["documentSync"], "getDocumentAndTreeChip">;
  },
  input: { threadId: ThreadId; turnId: TurnId },
): Promise<TurnReceiptChip | null> {
  const [chip, context] = await Promise.all([
    deps.documentSync.getDocumentAndTreeChip(input.threadId, input.turnId),
    reversalContext(deps, input),
  ]);
  if (!context?.receipts.length) return chip;
  const fates = (await planReceipts(deps, [...context.receipts].reverse(), context.thread)).map(
    ({ fate }) => fate,
  );
  if (chip?.control === "undo" || fates.includes("acts")) return { ...chip, control: "undo" };
  return {
    ...chip,
    control: "view_change",
    ...(fates.includes("taken") || chip?.undone ? { undone: true as const } : {}),
  };
}

async function reversalContext(
  deps: Pick<WorkReceiptReversalDeps, "blocks" | "turns" | "threads">,
  input: { threadId: ThreadId; turnId: TurnId },
): Promise<{ thread: Thread; receipts: ReversibleWorkReceipt[] } | null> {
  const [turn, thread] = await Promise.all([
    deps.turns.findById(input.turnId),
    deps.threads.findById(input.threadId),
  ]);
  if (!turn || turn.threadId !== input.threadId || !thread) return null;
  return { thread, receipts: await receiptsForTurn(deps, input.turnId) };
}

async function receiptsForTurn(
  deps: Pick<WorkReceiptReversalDeps, "blocks">,
  turnId: TurnId,
): Promise<ReversibleWorkReceipt[]> {
  return (await deps.blocks.listByTurn(turnId)).flatMap((block) => {
    const receipt = receiptFromContent(block.content);
    return receipt && isReversibleWorkReceipt(receipt) ? [receipt as ReversibleWorkReceipt] : [];
  });
}

async function lockReceiptState(
  deps: Pick<WorkReceiptReversalDeps, "works">,
  receipts: WorkReceipt[],
): Promise<void> {
  const ids = new Set<WorkId>(receipts.map(({ workId }) => workId));
  for (const workId of [...ids].sort()) await deps.works.lockById(workId);
}

async function planReceipts(
  deps: Pick<WorkReceiptReversalDeps, "works">,
  receipts: ReversibleWorkReceipt[],
  thread: Thread,
): Promise<PlannedStep[]> {
  const projectWorks = await deps.works.listByProject(thread.projectId, {
    includeDeleted: true,
    lifecycle: "all",
  });
  const works = new Map<WorkId, ShadowWork>(
    projectWorks.map((work) => [work.id, { ...work, deleted: !!work.deletedAt }]),
  );
  const fates = new Map<WorkId, { fate: WorkFate; message?: string }>();
  for (const receipt of receipts) {
    if (fates.has(receipt.workId)) continue;
    const turn = receipts.filter(({ workId }) => workId === receipt.workId);
    const first = turn.at(-1) ?? receipt;
    const work = works.get(receipt.workId);
    fates.set(receipt.workId, workFate(works, work, first, receipt));
    if (work && fates.get(receipt.workId)?.fate === "acts")
      work.deleted = first.operation === "create";
  }
  return receipts.map((receipt) => ({
    receipt,
    command: receipt.inverse.command,
    ...(fates.get(receipt.workId) ?? { fate: "stayed" }),
  }));
}

function workFate(
  works: Map<WorkId, ShadowWork>,
  work: ShadowWork | undefined,
  first: ReversibleWorkReceipt,
  last: ReversibleWorkReceipt,
): { fate: WorkFate; message?: string } {
  const startedDeleted = first.operation === "create";
  const endedDeleted = last.operation === "delete";
  const taken = startedDeleted
    ? !work || work.deleted
    : !!work && !work.deleted && (first.operation === "delete" || sameState(work, first.before));
  if (taken) return { fate: "taken" };
  if (
    !work ||
    work.deleted !== endedDeleted ||
    !sameState(work, endedDeleted ? last.before : last.after)
  )
    return { fate: "stayed", message: "Work state diverged from the receipt" };
  if (endedDeleted && !startedDeleted && hasIdentityConflict(works, work))
    return { fate: "stayed", message: "Deleted Work identity is no longer available" };
  return { fate: "acts" };
}

async function applyStep(
  deps: Pick<WorkReceiptReversalDeps, "works" | "workContextNotices" | "stopThreads">,
  receipt: ReversibleWorkReceipt,
  projectId: ProjectId,
): Promise<void> {
  if (receipt.operation === "create") {
    await deps.works.softDelete(receipt.workId, deps.stopThreads, projectId);
  } else if (receipt.operation === "update") {
    if (!receipt.before) throw new Error("Receipt state is incomplete");
    await applyState(deps, receipt.workId, receipt.before);
  } else {
    await deps.works.restore(receipt.workId, projectId);
    await deps.workContextNotices.workChanged(receipt.workId);
  }
}

async function applyState(
  deps: Pick<WorkReceiptReversalDeps, "works" | "workContextNotices">,
  workId: WorkId,
  state: WorkReceiptState,
) {
  let current = await deps.works.findById(workId);
  if (!current) throw new Error(`Work not found: ${workId}`);
  if (!state.archived && isWorkArchived(current)) {
    current = (
      await setWorkArchived(
        { works: deps.works, workContextNotices: deps.workContextNotices },
        workId,
        false,
        undefined,
        current.projectId,
      )
    ).after;
  }
  if (
    current.name !== state.name ||
    current.goal !== state.goal ||
    current.status !== state.status
  ) {
    current = (
      await updateWorkTransition(
        { works: deps.works, workContextNotices: deps.workContextNotices },
        workId,
        { name: state.name, goal: state.goal, status: state.status },
        undefined,
        current.projectId,
      )
    ).after;
  }
  if (state.archived && !isWorkArchived(current)) {
    await setWorkArchived(
      { works: deps.works, workContextNotices: deps.workContextNotices },
      workId,
      true,
      undefined,
      current.projectId,
    );
  }
}

function result(
  receipt: WorkReceipt,
  projectId: string,
  command: WorkReversalResult["command"],
  status: WorkReversalResult["status"],
  message?: string,
): WorkReceiptReversal {
  return {
    command,
    projectId,
    workId: receipt.workId,
    name: receipt.workName,
    status,
    ...(message ? { message } : {}),
  };
}

function sameState(
  work: Pick<Work, "name" | "goal" | "status" | "archivedAt">,
  state: WorkReceiptState | null,
) {
  return (
    !!state &&
    work.name === state.name &&
    work.goal === state.goal &&
    work.status === state.status &&
    isWorkArchived(work) === state.archived
  );
}

function hasIdentityConflict(works: Map<WorkId, ShadowWork>, work: ShadowWork) {
  return [...works.values()].some(
    (candidate) =>
      candidate.id !== work.id && !candidate.deleted && candidate.handle === work.handle,
  );
}

function receiptFromContent(content: JsonValue | null): WorkReceipt | null {
  if (!content || typeof content !== "object" || Array.isArray(content)) return null;
  const metadata = content.metadata;
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  return parseWorkReceipt(metadata.workReceipt);
}
