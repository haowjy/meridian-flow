import { modelDraftLabel } from "@meridian/contracts/drafts";
import { type PermissionDeniedReason, TOOL_EXCEPTION_CODE } from "@meridian/contracts/protocol";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import {
  settledWriteMode,
  type Work,
  type WorkReceipt,
  type WorkReceiptState,
} from "@meridian/contracts/works";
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
  return toolError({
    code: "work_not_found",
    message: reference.ok
      ? await deps.contextPorts.chatFiles.unknownWork(projectId, reference.work.handle)
      : reference.message,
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
    case "write_mode":
    case "switch":
    case "drafts":
    case "draft":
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
  | Extract<
      WorkCommand,
      { command: "list" | "create" | "write_mode" | "switch" | "drafts" | "draft" }
    >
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

const COMMANDS: { [C in CommandName]: CommandHandler<C> } = {
  async list(deps, thread, command) {
    const works = await deps.works.listByProject(thread.projectId, {
      lifecycle: command.archived ? "archived" : "active",
    });
    const currentWork =
      works.find((work) => work.id === thread.workId) ??
      (thread.workId ? await deps.works.findById(thread.workId) : null);
    const currentDraftLabels =
      currentWork && !currentWork.isNoWork
        ? (await deps.drafts.workDrafts.list(currentWork.id)).map(modelDraftLabel)
        : [];
    return {
      works: works.map(modelWork),
      currentDraftLabels,
      currentWorkHandle: currentWork?.handle ?? null,
      writeMode: thread.aiWriteMode,
      effectiveWriteMode: thread.effectiveAiWriteMode,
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
      recentThreads: threads.map(({ title, updatedAt }) => ({ title, updatedAt })),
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
  async switch(deps, thread, { work }) {
    const selection = work && work !== "none" ? { workHandle: work } : { workId: null };
    const { workId, aiWriteMode, previousWorkId } = await deps.threadWorks.setPlacement(
      thread.id,
      thread.projectId,
      selection,
    );
    const [current, drafts] = workId
      ? await Promise.all([deps.works.findById(workId), deps.drafts.workDrafts.list(workId)])
      : [null, []];
    return {
      handle: current?.handle ?? null,
      name: current?.name ?? "No Work",
      changed: workId !== previousWorkId,
      writeMode: aiWriteMode,
      draftLabels: drafts.map(modelDraftLabel),
    };
  },
  async drafts(deps, thread) {
    const currentWork = thread.workId ? await deps.works.findById(thread.workId) : null;
    if (!currentWork || currentWork.isNoWork) {
      return {
        noWork: true,
        drafts: [],
        currentDraftId: null,
        writeMode: thread.effectiveAiWriteMode,
      };
    }
    const drafts = await deps.drafts.workDrafts.list(currentWork.id, thread.userId);
    return {
      noWork: false,
      workHandle: currentWork.handle,
      workName: currentWork.name,
      currentDraftId: thread.draftId,
      writeMode: thread.effectiveAiWriteMode,
      drafts: drafts.map((draft) => ({
        id: draft.id,
        number: draft.number,
        name: draft.name,
        label: modelDraftLabel(draft),
        pendingDocumentCount: draft.pendingDocumentCount,
        pendingFolderCount: draft.pendingFolderCount,
        current: draft.id === thread.draftId,
      })),
    };
  },
  async draft(deps, thread, { draft: reference }) {
    const resolved = await deps.resolveDraftReference({
      workId: thread.workId,
      currentDraftId: thread.draftId,
      reference,
    });
    if (resolved.kind === "no_work") {
      return { outcome: "no_work", writeMode: thread.aiWriteMode };
    }
    if (resolved.kind === "fresh") {
      const placed = await deps.threadWorks.setPlacement(thread.id, thread.projectId, {
        workId: thread.workId,
        draftIntent: resolved.intent,
      });
      if (!placed.draftId || placed.draftId === thread.draftId) {
        return {
          outcome: "archived",
          currentDraftLabel: resolved.currentLabel,
          writeMode: placed.aiWriteMode,
        };
      }
      deps.publishDraftHint?.(thread.projectId, placed.draftId);
      const updated = thread.workId
        ? await deps.drafts.workDrafts.list(thread.workId, thread.userId)
        : [];
      const created = updated.find((draft) => draft.id === placed.draftId);
      return {
        outcome: "created",
        draftId: placed.draftId,
        draftNumber: created?.number ?? null,
        draftLabel: created ? modelDraftLabel(created) : null,
        writeMode: placed.aiWriteMode,
      };
    }
    if (resolved.kind === "matched") {
      const alreadyOnDraft = resolved.draft.id === thread.draftId;
      if (alreadyOnDraft && thread.effectiveAiWriteMode === "draft") {
        return {
          outcome: "unchanged",
          draftId: resolved.draft.id,
          draftNumber: resolved.draft.number,
          draftLabel: resolved.draftLabel,
          writeMode: thread.effectiveAiWriteMode,
        };
      }
      const placed = await deps.threadWorks.setPlacement(thread.id, thread.projectId, {
        draftId: resolved.draft.id,
      });
      if (placed.draftId !== resolved.draft.id) {
        return {
          outcome: "archived",
          currentDraftLabel: resolved.currentLabel,
          writeMode: placed.aiWriteMode,
        };
      }
      return {
        outcome: alreadyOnDraft ? "unchanged" : "switched",
        draftId: resolved.draft.id,
        draftNumber: resolved.draft.number,
        draftLabel: resolved.draftLabel,
        writeMode: placed.aiWriteMode,
      };
    }
    if (resolved.kind === "ambiguous") {
      return {
        outcome: "ambiguous",
        requested: resolved.requested,
        matches: resolved.matches,
        currentDraftLabel: resolved.currentLabel,
      };
    }
    return {
      outcome: "not_found",
      requested: resolved.requested,
      currentDraftLabel: resolved.currentLabel,
      draftLabels: resolved.draftLabels,
    };
  },
  async write_mode(deps, thread, { mode }, ctx) {
    const settled = settledWriteMode(mode, thread.draftId);
    await deps.controls.enqueueControl({
      projectId: thread.projectId,
      threadId: thread.id as ThreadId,
      id: crypto.randomUUID(),
      provenance: { kind: "agent", threadId: thread.id },
      control: { kind: "write_mode", mode: settled },
    });
    if (settled !== mode) {
      return {
        mode: settled,
        applies: ctx.writeModeApplies ?? "next_reply",
        note: "This chat has no Work, so it writes in auto-apply. Move it into a Work (`work switch`) to hold edits for review.",
      };
    }
    return { mode: settled, applies: ctx.writeModeApplies ?? "next_reply" };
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
