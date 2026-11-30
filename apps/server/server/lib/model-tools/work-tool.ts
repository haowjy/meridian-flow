import { type PermissionDeniedReason, TOOL_EXCEPTION_CODE } from "@meridian/contracts/protocol";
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
} from "../../domains/projects/index.js";
import {
  actionPolicy,
  handlerToolResult,
  type ModelWork,
  type ToolHandlerContext,
  type ToolRegistry,
  type WorkCommand,
  type WorkShowResult,
} from "../../domains/runtime/index.js";
import { RebindThreadWorkError, switchThreadWork } from "../../domains/threads/index.js";
import { WorkLifecycleUnavailableError } from "../../shared/work-lifecycle.js";
import {
  isToolError,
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

function updateReceipt({
  before,
  after,
  changed,
}: {
  before: Work;
  after: Work;
  changed: boolean;
}) {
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
      ? await deps.contextPorts.chatFiles.unknownWork(projectId, ref)
      : reference.message,
    workHandle: ref,
  });
}

async function resolveSwitch(
  deps: ToolWiringDeps,
  thread: Thread,
  handle: string | null | undefined,
): Promise<Resolution> {
  let work: Work;
  if (handle && handle !== "none") {
    const found = await workByHandle(deps, thread.projectId, handle);
    if (isToolError(found)) return { ok: false, result: found };
    if (workLifecycleState(found) === "deleted") {
      return {
        ok: false,
        result: toolError({
          code: "work_not_found",
          message: await deps.contextPorts.chatFiles.unknownWork(thread.projectId, handle),
          workHandle: handle,
        }),
      };
    }
    work = found;
  } else {
    const noWork = await deps.works.findNoWork(thread.projectId);
    if (!noWork)
      return { ok: false, result: toolError({ message: "No Work is missing for this project" }) };
    work = noWork;
  }
  const named = work.handle ?? "No Work";
  if (workLifecycleState(work) === "archived") {
    return {
      ok: false,
      result: toolError({
        code: "work_archived",
        message: `Work ${named} is archived.`,
      }),
    };
  }
  const current = await deps.threadWorks.findPrimary(thread.id as ThreadId);
  const currentId = current?.workId ?? (work.isNoWork ? work.id : null);
  if (currentId === work.id)
    return { ok: false, result: { message: `This chat is already in ${named}.` } };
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

function workLifecycleMessage(
  reason: "work_archived" | "work_deleted" | "work_missing",
  workHandle: string | null,
): string {
  if (reason !== "work_archived") {
    return workHandle ? `Work ${workHandle} is unavailable.` : "The requested Work is unavailable.";
  }
  if (!workHandle) return "The requested Work is archived and read-only.";
  return `Work ${workHandle} is archived and read-only.`;
}

function policyRefusal(message: string): ToolErrorOutput {
  return toolError({
    code: "permission_denied",
    reason: "action_denied" satisfies PermissionDeniedReason,
    message,
  });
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
  | { ok: false; result: ToolErrorOutput | { message: string } };

function expectedWorkError(error: unknown, workHandle: string | undefined): ToolErrorOutput | null {
  if (error instanceof WorkNameRequiredError)
    return toolError({ code: "invalid_work_name", message: error.message });
  if (error instanceof WorkLockedError)
    return toolError({ code: error.code, message: error.message });
  if (error instanceof WorkLifecycleUnavailableError)
    return toolError({
      code: error.state === "archived" ? "work_archived" : "work_not_found",
      message: workLifecycleMessage(`work_${error.state}`, workHandle ?? error.workHandle),
    });
  if (error instanceof RebindThreadWorkError)
    return toolError({
      code: error.code === "target_work_unavailable" ? "work_archived" : "work_not_found",
      message:
        error.code === "target_work_unavailable"
          ? "That Work is no longer available."
          : "This chat or Work is no longer available.",
    });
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
  return updateReceipt(
    await setWorkArchived(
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
      deps.threads.listRecentByWork(thread.projectId, work.id, 10),
      deps.drafts.draftReview.list({ draft: thread.draftId }),
    ]);
    return {
      work: modelWork(work),
      recentThreads: threads.map(({ title, updatedAt }) => ({ title, updatedAt })),
      drafts,
    } satisfies WorkShowResult;
  },
  async update(deps, thread, command) {
    try {
      return updateReceipt(
        await updateWorkTransition(
          { works: deps.works, workContextNotices: deps.workContextNotices },
          command.work.id,
          { name: command.name, goal: command.goal, status: command.status },
          command.work.projectId,
          { originThreadId: thread.id },
        ),
      );
    } catch (cause) {
      if (cause instanceof WorkLifecycleUnavailableError && cause.state !== "missing") {
        const work = await deps.works.findById(command.work.id);
        if (work) return { ...modelWork(work), closed: cause.state };
      }
      throw cause;
    }
  },
  archive: (deps, thread, { work }) => archiving(deps, thread, work, true),
  unarchive: (deps, thread, { work }) => archiving(deps, thread, work, false),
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
    const rebound = await deps.transaction(
      () => switchThreadWork(deps, { threadId: thread.id as ThreadId, workId: work.id }, "model"),
      { projectId: thread.projectId, label: "thread.rebind_work" },
    );
    return { handle: rebound.after.handle, name: rebound.after.name };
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
    if (!thread) return toolError({ message: `Thread not found: ${ctx.threadId}` });

    const resolution = await resolveWorkCommand(deps, thread, command);
    if (!resolution.ok) return resolution.result;
    const resolved = resolution.command;

    const permission = await deps.readChainPermission(thread.id as ThreadId);
    const decision = actionPolicy(permission, `work.${resolved.command}`);
    if (decision === "deny") return policyRefusal("This agent can read but can't change Works.");
    try {
      return await executeWorkCommand(deps, thread, resolved);
    } catch (error) {
      const expected = expectedWorkError(
        error,
        "work" in command && command.work ? command.work : undefined,
      );
      if (expected) return expected;
      return toolError({
        code: TOOL_EXCEPTION_CODE,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  };
}
