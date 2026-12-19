import { modelDraftLabel, type WorkDraft } from "@meridian/contracts/drafts";
import { formatHandleLabel } from "@meridian/contracts/handles";
import { type PermissionDeniedReason, TOOL_EXCEPTION_CODE } from "@meridian/contracts/protocol";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import type { Work, WorkReceipt, WorkReceiptState } from "@meridian/contracts/works";
import { unknownWorkMessage } from "../../domains/context/index.js";
import {
  createWork,
  setWorkArchived,
  softDeleteWork,
  updateWorkTransition,
  WorkLockedError,
  WorkNameRequiredError,
  type WorkTransition,
} from "../../domains/projects/index.js";
import {
  actionPolicy,
  type ModelWork,
  type ToolHandlerContext,
  type WorkCommand,
  type WorkShowResult,
} from "../../domains/runtime/index.js";
import { WorkLifecycleUnavailableError } from "../../shared/work-lifecycle.js";
import { orReturnedWhenDeleted } from "../work-command.js";
import {
  isToolError,
  operationFailed,
  type ToolErrorOutput,
  type ToolWiringDeps,
  toolError,
} from "./tool-context.js";

function modelWork(work: Work): ModelWork {
  const {
    handle,
    name,
    goal,
    status,
    archivedAt,
    createdAt,
    updatedAt,
    lastActivityAt,
    pendingDocumentCount,
    pendingFolderCount,
  } = work;
  return {
    handle,
    name,
    goal,
    status,
    archivedAt,
    createdAt,
    updatedAt,
    lastActivityAt,
    pendingDocumentCount,
    pendingFolderCount,
  };
}

function receiptState(work: Work): WorkReceiptState {
  return {
    name: work.name,
    goal: work.goal,
    status: work.status,
    archived: work.archivedAt !== null,
  };
}

async function settleMutation(
  deps: ToolWiringDeps,
  work: Work,
  effect: () => Promise<WorkTransition>,
) {
  const result = await orReturnedWhenDeleted(deps.works, work.id, effect);
  if ("work" in result) return { ...modelWork(result.work), closed: "deleted" };

  const { before, after, changed } = result;
  return {
    output: modelWork(after),
    metadata: {
      workReceipt: {
        operation: "update",
        changed,
        workId: after.id,
        workName: after.name,
        before: receiptState(before),
        after: receiptState(after),
        inverse: changed
          ? { command: "update", workId: before.id, state: receiptState(before) }
          : null,
      } satisfies WorkReceipt,
    },
  };
}

async function workByHandle(
  deps: ToolWiringDeps,
  projectId: string,
  ref: string,
): Promise<Work | ToolErrorOutput> {
  const reference = await deps.contextPorts.chatFiles.workReference(projectId, ref);
  const work = reference.ok
    ? await deps.works.findByHandle(projectId, reference.work.handle)
    : null;
  if (work) return work;
  const reason = reference.ok
    ? await deps.contextPorts.chatFiles.unknownWork(projectId, reference.work.handle)
    : reference.message;
  const needsList = reference.ok || reason === unknownWorkMessage(ref);
  return toolError({
    code: "work_not_found",
    message: needsList ? `${reason} Run work list to see Works.` : reason,
    workHandle: ref,
  });
}

async function resolveWorkCommand(
  deps: ToolWiringDeps,
  thread: Thread,
  command: WorkCommand,
): Promise<Resolution> {
  switch (command.command) {
    case "list":
    case "create":
    case "write_into":
    case "switch":
    case "drafts":
      return { ok: true, command };

    default: {
      const work = await workByHandle(deps, thread.projectId, command.work);
      return isToolError(work)
        ? { ok: false, result: work }
        : { ok: true, command: { ...command, work } };
    }
  }
}

type ResolvedWorkCommand =
  | Extract<WorkCommand, { command: "list" | "create" | "write_into" | "switch" | "drafts" }>
  | (Omit<Extract<WorkCommand, { command: "show" }>, "work"> & { work: Work })
  | (Omit<Extract<WorkCommand, { command: "update" }>, "work"> & { work: Work })
  | { [C in "archive" | "unarchive" | "delete"]: { command: C; work: Work } }[
      | "archive"
      | "unarchive"
      | "delete"];

type Resolution =
  | { ok: true; command: ResolvedWorkCommand }
  | { ok: false; result: ToolErrorOutput };

function expectedWorkError(error: unknown, command: ResolvedWorkCommand): ToolErrorOutput | null {
  if (error instanceof WorkNameRequiredError)
    return toolError({ code: "invalid_work_name", message: error.message });
  if (error instanceof WorkLockedError)
    return toolError({ code: error.code, message: error.message });
  if (error instanceof WorkLifecycleUnavailableError) {
    return toolError({
      code: "work_not_found",
      message: operationFailed(`work ${command.command}`, "work_unavailable"),
    });
  }
  return null;
}

type CommandName = ResolvedWorkCommand["command"];
type CommandOf<C extends CommandName> = Extract<ResolvedWorkCommand, { command: C }>;
type CommandHandler<C extends CommandName> = (
  deps: ToolWiringDeps,
  thread: Thread,
  command: CommandOf<C>,
  ctx: ToolHandlerContext,
) => Promise<unknown>;

async function archiving(deps: ToolWiringDeps, work: Work, archived: boolean) {
  return settleMutation(deps, work, () =>
    setWorkArchived({ works: deps.works }, work.id, archived, work.projectId),
  );
}

interface TargetPlacement {
  workId: string | null;
  workHandle: string | null;
  workName: string;
  archived: boolean;
  draftId: string | null;
  draftLabel: string | null;
  targetLabel: string;
  drafts: WorkDraft[];
}

interface ReplyTargets {
  applies: "immediate" | "next_reply";
  current: TargetPlacement;
  next: TargetPlacement | null;
  nextReply?: string;
  pinnedTarget?: string;
}

type Placement = { workId: string | null; draftId: string | null };

function formatTargetSummary(target: TargetPlacement, includeWork: boolean): string {
  if (!includeWork) return target.targetLabel;
  const work = target.workHandle
    ? formatHandleLabel(target.workHandle, target.workName)
    : "Not in a Work";
  return `${work}, ${target.targetLabel}`;
}

async function resolveReplyTargets(
  deps: ToolWiringDeps,
  thread: Thread,
  ctx: ToolHandlerContext,
  nextOverride?: Placement,
): Promise<ReplyTargets> {
  const applies = ctx.writeTargetApplies ?? "next_reply";
  const workCache = new Map<string, Work | null>();
  const draftsCache = new Map<string, WorkDraft[]>();

  async function loadWork(workId: string | null): Promise<Work | null> {
    if (!workId) return null;
    if (workCache.has(workId)) return workCache.get(workId) ?? null;
    const work = await deps.works.findById(workId);
    workCache.set(workId, work);
    return work;
  }

  async function loadDrafts(workId: string): Promise<WorkDraft[]> {
    const cached = draftsCache.get(workId);
    if (cached) return cached;
    const drafts = await deps.drafts.workDrafts.list(workId, thread.userId);
    draftsCache.set(workId, drafts);
    return drafts;
  }

  async function resolvePlacement(raw: {
    workId: string | null;
    draftId: string | null;
  }): Promise<TargetPlacement> {
    const work = await loadWork(raw.workId);
    if (!work || work.isNoWork) {
      return {
        workId: null,
        workHandle: null,
        workName: "Not in a Work",
        archived: false,
        draftId: null,
        draftLabel: null,
        targetLabel: "Auto-apply",
        drafts: [],
      };
    }
    const drafts = await loadDrafts(work.id);
    const matched = raw.draftId ? (drafts.find((draft) => draft.id === raw.draftId) ?? null) : null;
    const draftLabel = raw.draftId ? (matched ? modelDraftLabel(matched) : "Draft") : null;
    return {
      workId: work.id,
      workHandle: work.handle,
      workName: work.name,
      archived: work.archivedAt !== null,
      draftId: raw.draftId,
      draftLabel,
      targetLabel: draftLabel ?? "Auto-apply",
      drafts,
    };
  }

  const liveRaw = nextOverride ?? { workId: thread.workId, draftId: thread.draftId };
  if (applies === "immediate" || !ctx.workBinding) {
    const current = await resolvePlacement(liveRaw);
    return { applies, current, next: null };
  }

  const current = await resolvePlacement({
    workId: ctx.workBinding.workId,
    draftId: ctx.workBinding.draftId,
  });
  const live = await resolvePlacement(liveRaw);
  if (current.workId === live.workId && current.draftId === live.draftId) {
    return { applies, current, next: null };
  }
  const workChanged = current.workId !== live.workId;
  return {
    applies,
    current,
    next: live,
    nextReply: formatTargetSummary(live, workChanged),
    pinnedTarget: formatTargetSummary(current, workChanged),
  };
}

type Placed = Awaited<ReturnType<ToolWiringDeps["threadWorks"]["setPlacement"]>>;

/**
 * The one retarget decision: the placement reached what the AI asked for, and that differs from
 * what this reply writes to (`ctx.workBinding`). It reads nothing, so no later read failure can
 * lose a committed change.
 */
function settledAgainstReply(ctx: ToolHandlerContext, placed: Placed | undefined) {
  const pin = ctx.workBinding;
  if (!placed?.reached || !placed.binding || !pin || ctx.writeTargetApplies === "immediate") {
    return { retargets: false, inThisReply: false };
  }
  const same = placed.binding.workId === pin.workId && placed.binding.draftId === pin.draftId;
  return { retargets: !same && ctx.continuesInRun === true, inThisReply: same };
}

/**
 * Every `switch`/`write_into` outcome ends here; `placed` is the placement's own report, absent
 * when the call never reached `setPlacement`.
 */
async function targetOutcome(
  deps: ToolWiringDeps,
  thread: Thread,
  ctx: ToolHandlerContext,
  placed: Placed | undefined,
  build: (targets: ReplyTargets) => Record<string, unknown>,
) {
  const { retargets, inThisReply } = settledAgainstReply(ctx, placed);
  if (!retargets) {
    const targets = await resolveReplyTargets(deps, thread, ctx, placed);
    return {
      ...build(targets),
      applies: targets.applies,
      ...(inThisReply ? { inThisReply: true } : {}),
      ...(targets.pinnedTarget ? { pinnedTarget: targets.pinnedTarget } : {}),
    };
  }
  const plainLabel = placed?.draftId ? "a draft" : "Auto-apply";
  let output: Record<string, unknown> & { nowWritesTo: string };
  try {
    const targets = await resolveReplyTargets(deps, thread, ctx, placed);
    output = { ...build(targets), nowWritesTo: targets.nextReply ?? plainLabel };
  } catch {
    // The change is committed; only its description failed. The loop must still hear of it.
    output = { nowWritesTo: plainLabel };
  }
  return { output, metadata: { targetChangedTo: output.nowWritesTo } };
}

const COMMANDS: { [C in CommandName]: CommandHandler<C> } = {
  async list(deps, thread, command, ctx) {
    const works = await deps.works.listByProject(thread.projectId, {
      lifecycle: command.archived ? "archived" : "active",
    });
    const targets = await resolveReplyTargets(deps, thread, ctx);
    return {
      works: works.map(modelWork),
      currentWorkHandle: targets.current.workHandle,
      targetLabel: targets.current.draftLabel,
      archived: targets.current.archived,
      ...(targets.nextReply ? { nextReply: targets.nextReply } : {}),
    };
  },
  async create(deps, thread, command) {
    const work = await createWork(
      { works: deps.works },
      {
        projectId: thread.projectId,
        createdByUserId: thread.userId,
        name: command.name,
        goal: command.goal,
      },
    );
    return {
      output: modelWork(work),
      metadata: {
        workReceipt: {
          operation: "create",
          changed: true,
          workId: work.id,
          workName: work.name,
          before: null,
          after: receiptState(work),
          inverse: { command: "delete", workId: work.id },
        } satisfies WorkReceipt,
      },
    };
  },
  async show(deps, thread, { work }) {
    const [threads, workDrafts] = await Promise.all([
      deps.threads.listRecentByWork(thread.projectId, work.id, 10, thread.userId),
      deps.drafts.workDrafts.list(work.id, thread.userId),
    ]);
    const drafts = (
      await Promise.all(
        workDrafts.map((draft) =>
          deps.drafts.draftReview.list({ draft: draft.id, accountId: thread.userId }),
        ),
      )
    ).flat();
    return {
      work: modelWork(work),
      recentThreads: threads.map(({ ref, title, updatedAt }) => ({ ref, title, updatedAt })),
      drafts,
      draftLabels: workDrafts.map(modelDraftLabel),
    } satisfies WorkShowResult;
  },
  update(deps, _thread, command) {
    return settleMutation(deps, command.work, () =>
      updateWorkTransition(
        { works: deps.works },
        command.work.id,
        { name: command.name, goal: command.goal, status: command.status },
        command.work.projectId,
      ),
    );
  },
  archive: (deps, _thread, { work }) => archiving(deps, work, true),
  unarchive: (deps, _thread, { work }) => archiving(deps, work, false),
  async delete(deps, _thread, { work }) {
    const transition = await softDeleteWork(
      { works: deps.works, stopThreads: deps.stopThreads },
      work.id,
      work.projectId,
    );
    const before = transition.before ?? work;
    return {
      output: modelWork(transition.after ?? before),
      metadata: {
        workReceipt: {
          operation: "delete",
          changed: transition.changed,
          workId: before.id,
          workName: before.name,
          before: receiptState(before),
          after: null,
          inverse: transition.changed ? { command: "restore", workId: before.id } : null,
        } satisfies WorkReceipt,
      },
    };
  },
  async switch(deps, thread, { work }, ctx) {
    const selection = work && work !== "none" ? { workHandle: work } : { workId: null };
    const placed = await deps.threadWorks.setPlacement(thread.id, thread.projectId, selection);
    if (!placed.reached && work && work !== "none") {
      const known = await deps.works.findByHandle(thread.projectId, work);
      const [why, nextStep] = known?.archivedAt
        ? [`Work ${work} is archived.`, "Unarchive it first with work unarchive."]
        : [
            await deps.contextPorts.chatFiles.unknownWork(thread.projectId, work),
            "Run work list to see Works.",
          ];
      return toolError({
        code: "work_not_found",
        message: `${why} This chat's Work didn't change. ${nextStep}`,
        workHandle: work,
      });
    }
    return targetOutcome(deps, thread, ctx, placed, (targets) => {
      const destination = targets.next ?? targets.current;
      return {
        handle: destination.workHandle,
        name: destination.workName,
        changed: placed.workId !== placed.previousWorkId,
        targetLabel: destination.draftLabel,
        archived: destination.archived,
        draftLabels: destination.drafts.map(modelDraftLabel),
      };
    });
  },
  async drafts(deps, thread, _command, ctx) {
    const targets = await resolveReplyTargets(deps, thread, ctx);
    const { current } = targets;
    // List the Work write_into acts on: after a mid-reply switch, that's the next reply's.
    const listed = targets.next ?? current;
    const nextReply = targets.nextReply ? { nextReply: targets.nextReply } : {};
    if (listed.workId === null) {
      return { noWork: true, drafts: [], currentDraftId: null, targetLabel: null, ...nextReply };
    }
    return {
      noWork: false,
      workHandle: listed.workHandle,
      workName: listed.workName,
      currentDraftId: current.draftId,
      targetLabel: current.draftLabel,
      archived: current.archived,
      ...nextReply,
      drafts: listed.drafts.map((draft) => ({
        id: draft.id,
        number: draft.number,
        name: draft.name,
        label: modelDraftLabel(draft),
        pendingDocumentCount: draft.pendingDocumentCount,
        pendingFolderCount: draft.pendingFolderCount,
        current: draft.id === current.draftId,
      })),
    };
  },
  async write_into(deps, thread, { target }, ctx) {
    const outcome = (
      placed: Placed | undefined,
      build: (targets: ReplyTargets) => Record<string, unknown>,
    ) => targetOutcome(deps, thread, ctx, placed, build);
    const workMoved = (placed: Placed) =>
      outcome(placed, (targets) => {
        const destination = targets.next ?? targets.current;
        return {
          outcome: "work_moved",
          workHandle: destination.workHandle,
          workName: destination.workName,
          currentTargetLabel: destination.targetLabel,
          draftLabels: destination.drafts.map(modelDraftLabel),
        };
      });
    const archived = (currentLabel: string | null) =>
      outcome(undefined, () => ({
        outcome: "archived",
        currentTargetLabel: currentLabel ?? "Auto-apply",
      }));
    const resolved = await deps.resolveDraftReference({
      workId: thread.workId,
      currentDraftId: thread.draftId,
      reference: target,
    });
    if (resolved.kind === "auto") {
      const placed = await deps.threadWorks.setPlacement(thread.id, thread.projectId, {
        draftId: null,
      });
      return outcome(placed, () => ({
        outcome: thread.draftId === null ? "unchanged" : "switched",
        draftId: null,
        targetLabel: "Auto-apply",
      }));
    }
    if (resolved.kind === "no_work") return outcome(undefined, () => ({ outcome: "no_work" }));
    if (resolved.kind === "fresh") {
      const placed = await deps.threadWorks.setPlacement(thread.id, thread.projectId, {
        workId: thread.workId,
        draftId: null,
        create: true,
        userId: thread.userId,
      });
      if (placed.workId === null) return outcome(placed, () => ({ outcome: "no_work" }));
      if (placed.workId !== thread.workId) return workMoved(placed);
      const created = placed.draft;
      if (!placed.reached || !created) return archived(resolved.currentLabel);
      return outcome(placed, () => ({
        outcome: "created",
        draftId: created.id,
        draftNumber: created.number,
        targetLabel: modelDraftLabel(created),
      }));
    }
    if (resolved.kind === "matched") {
      const placed = await deps.threadWorks.setPlacement(thread.id, thread.projectId, {
        draftId: resolved.draft.id,
      });
      if (!placed.reached) {
        if (placed.workId === null) return outcome(placed, () => ({ outcome: "no_work" }));
        if (placed.workId !== thread.workId) return workMoved(placed);
        const work = thread.workId ? await deps.works.findById(thread.workId) : null;
        if (work?.archivedAt) return archived(resolved.currentLabel);
        return outcome(placed, (targets) => {
          const destination = targets.next ?? targets.current;
          return {
            outcome: "not_found",
            requested: String(target),
            currentTargetLabel: destination.targetLabel,
            draftLabels: destination.drafts.map(modelDraftLabel),
          };
        });
      }
      return outcome(placed, () => ({
        outcome: resolved.draft.id === thread.draftId ? "unchanged" : "switched",
        draftId: resolved.draft.id,
        draftNumber: resolved.draft.number,
        targetLabel: resolved.draftLabel,
      }));
    }
    if (resolved.kind === "ambiguous") {
      return outcome(undefined, () => ({
        outcome: "ambiguous",
        requested: resolved.requested,
        matches: resolved.matches,
        currentTargetLabel: resolved.currentLabel ?? "Auto-apply",
      }));
    }
    return outcome(undefined, () => ({
      outcome: "not_found",
      requested: resolved.requested,
      currentTargetLabel: resolved.currentLabel ?? "Auto-apply",
      draftLabels: resolved.draftLabels,
    }));
  },
};

function executeWorkCommand(
  deps: ToolWiringDeps,
  thread: Thread,
  command: ResolvedWorkCommand,
  ctx: ToolHandlerContext,
): Promise<unknown> {
  const run = COMMANDS[command.command] as CommandHandler<CommandName>;
  return run(deps, thread, command as CommandOf<CommandName>, ctx);
}

export function createWorkHandler(deps: ToolWiringDeps) {
  return async (input: unknown, ctx: ToolHandlerContext) => {
    const command = input as WorkCommand;
    const thread = await deps.threads.findById(ctx.threadId);
    if (!thread)
      return toolError({ message: operationFailed(`work ${command.command}`, "thread_not_found") });

    const resolution = await resolveWorkCommand(deps, thread, command);
    if (!resolution.ok) return resolution.result;
    const resolved = resolution.command;

    const permission = await deps.readChainPermission(thread.id as ThreadId);
    const decision = actionPolicy(permission, `work.${resolved.command}`);
    if (decision === "deny")
      return toolError({
        code: "permission_denied",
        reason: "action_denied" satisfies PermissionDeniedReason,
        message:
          "You can't change Works with read permission. You can still use work list, work show and work drafts.",
      });
    try {
      return await executeWorkCommand(deps, thread, resolved, ctx);
    } catch (error) {
      const expected = expectedWorkError(error, resolved);
      if (expected) return expected;
      return toolError({
        code: TOOL_EXCEPTION_CODE,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
