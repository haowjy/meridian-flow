import { type PermissionDeniedReason, TOOL_EXCEPTION_CODE } from "@meridian/contracts/protocol";
import { deletionRestorableDays } from "@meridian/contracts/retention";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { Thread } from "@meridian/contracts/threads";
import type { Work, WorkReceipt, WorkReceiptState } from "@meridian/contracts/works";
import { workLifecycleState } from "@meridian/contracts/works";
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
import { RebindThreadWorkError, switchThreadWork } from "../../domains/threads/index.js";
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
  if (changed) await deps.publishProjectWorksHint?.(after.projectId);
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

async function resolveSwitch(
  deps: ToolWiringDeps,
  thread: Thread,
  handle: string | null | undefined,
): Promise<Resolution> {
  const work =
    handle && handle !== "none"
      ? await workByHandle(deps, thread.projectId, handle)
      : await deps.works.findNoWork(thread.projectId);
  if (!work) {
    return {
      ok: false,
      result: toolError({ message: operationFailed("work switch", "no_work_missing") }),
    };
  }
  if (isToolError(work)) return { ok: false, result: work };
  const { handle: workHandle, deletedAt } = work;
  if (deletedAt) {
    const days = deletionRestorableDays(deletedAt);
    const name = workHandle ? `Work ${workHandle}` : "That Work";
    return {
      ok: false,
      result: toolError({
        code: "work_not_found",
        message:
          days === null
            ? `${name} was deleted. Choose an active Work from work list.`
            : `${name} was deleted; restorable for ${days} ${days === 1 ? "day" : "days"}. Ask the writer to restore it, or choose an active Work from work list.`,
        ...(workHandle ? { workHandle } : {}),
      }),
    };
  }
  const named = workHandle ?? "No Work";
  if (workLifecycleState(work) === "archived") {
    return {
      ok: false,
      result: toolError({
        code: "work_archived",
        message: `Work ${named} is archived. Use work unarchive before switching to it, or choose an active Work.`,
      }),
    };
  }
  return { ok: true, command: { command: "switch", work } };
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
      return { ok: true, command };
    case "switch":
      return resolveSwitch(deps, thread, command.work);
    default: {
      const work = await workByHandle(deps, thread.projectId, command.work);
      return isToolError(work)
        ? { ok: false, result: work }
        : { ok: true, command: { ...command, work } };
    }
  }
}

type ResolvedWorkCommand =
  | Extract<WorkCommand, { command: "list" | "create" | "write_mode" }>
  | (Omit<Extract<WorkCommand, { command: "show" }>, "work"> & { work: Work })
  | (Omit<Extract<WorkCommand, { command: "update" }>, "work"> & { work: Work })
  | { [C in "archive" | "unarchive" | "delete" | "switch"]: { command: C; work: Work } }[
      | "archive"
      | "unarchive"
      | "delete"
      | "switch"];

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
  if (error instanceof RebindThreadWorkError) {
    const workUnavailable =
      error.code === "current_work_unavailable" || error.code === "target_work_unavailable";
    return toolError({
      code: workUnavailable ? "work_unavailable" : "work_not_found",
      message: operationFailed("work switch", error.code),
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
) => Promise<unknown>;

async function archiving(deps: ToolWiringDeps, thread: Thread, work: Work, archived: boolean) {
  return settleMutation(deps, work, () =>
    setWorkArchived(
      { works: deps.works, workContextNotices: deps.workContextNotices },
      work.id,
      archived,
      work.projectId,
      { originThreadId: thread.id },
    ),
  );
}

const COMMANDS: { [C in CommandName]: CommandHandler<C> } = {
  async list(deps, thread, command) {
    const works = await deps.works.listByProject(thread.projectId, {
      lifecycle: command.archived ? "archived" : "active",
    });
    return works.map(modelWork);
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
    await deps.publishProjectWorksHint?.(thread.projectId);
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
    const [threads, drafts] = await Promise.all([
      deps.threads.listRecentByWork(thread.projectId, work.id, 10, thread.userId),
      deps.drafts.draftReview.list({ draft: thread.draftId, accountId: thread.userId }),
    ]);
    return {
      work: modelWork(work),
      recentThreads: threads.map(({ title, updatedAt }) => ({ title, updatedAt })),
      drafts,
    } satisfies WorkShowResult;
  },
  update(deps, thread, command) {
    return settleMutation(deps, command.work, () =>
      updateWorkTransition(
        { works: deps.works, workContextNotices: deps.workContextNotices },
        command.work.id,
        { name: command.name, goal: command.goal, status: command.status },
        command.work.projectId,
        { originThreadId: thread.id },
      ),
    );
  },
  archive: (deps, thread, { work }) => archiving(deps, thread, work, true),
  unarchive: (deps, thread, { work }) => archiving(deps, thread, work, false),
  async delete(deps, _thread, { work }) {
    const transition = await softDeleteWork(
      { works: deps.works, stopThreads: deps.stopThreads },
      work.id,
      work.projectId,
    );
    if (transition.changed) {
      await deps.publishProjectWorksHint?.(work.projectId);
      await deps.publishProjectChatsHint?.(work.projectId);
    }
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
    const rebound = await deps.transaction(
      () => switchThreadWork(deps, { threadId: thread.id as ThreadId, workId: work.id }, "model"),
      { projectId: thread.projectId, label: "thread.rebind_work" },
    );
    if (rebound.changed) {
      await deps.publishProjectChatsHint?.(thread.projectId);
    }
    return rebound.changed
      ? { handle: rebound.after.handle, name: rebound.after.name }
      : { message: `This chat is already in ${rebound.after.handle ?? "No Work"}.` };
  },
  async write_mode(deps, thread, { mode }) {
    await deps.controls.enqueueControl({
      projectId: thread.projectId,
      threadId: thread.id as ThreadId,
      id: crypto.randomUUID(),
      provenance: { kind: "agent", threadId: thread.id },
      control: { kind: "write_mode", mode },
    });
    return { mode, applies: "next_reply" };
  },
};

function executeWorkCommand(
  deps: ToolWiringDeps,
  thread: Thread,
  command: ResolvedWorkCommand,
): Promise<unknown> {
  const run = COMMANDS[command.command] as CommandHandler<CommandName>;
  return run(deps, thread, command as CommandOf<CommandName>);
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
          "You can't change Works with read permission. You can still use work list and work show.",
      });
    try {
      return await executeWorkCommand(deps, thread, resolved);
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
