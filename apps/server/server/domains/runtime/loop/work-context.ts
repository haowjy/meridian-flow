import { formatAddress } from "@meridian/contracts/address";
import type { AgentPermission } from "@meridian/contracts/agents";
import type { ProjectId, ThreadId, UserId } from "@meridian/contracts/runtime";
import type { ThreadWorkBinding } from "@meridian/contracts/threads";
import {
  type AiWriteMode,
  isWorkArchived,
  type ThreadExecutionContext,
  type Work,
  workLifecycleState,
} from "@meridian/contracts/works";
import type { WorkRepository } from "../../projects/index.js";
import {
  hashWorkspaceState,
  type ThreadRepository,
  type TopPrimaryChatResolver,
  threadExecutionContext,
} from "../../threads/index.js";
import { mayChangeWorks } from "./permissions/action-policy.js";
import { attachedSpacesInstruction } from "./system-instructions/runtime-uris.js";

export interface CurrentWorkBinding {
  projectId: ProjectId;
  execution: ThreadExecutionContext;
  workspaceFingerprint?: string;
}

export interface RenderedWorkContext {
  text: string;
  current: CurrentWorkBinding;
}

export interface RenderStandingInput {
  threadId: ThreadId;
  workBinding?: ThreadWorkBinding;
  aiWriteMode?: AiWriteMode;
  attachedSpaces?: readonly { alias: string; mode: "read" | "edit" }[];
  connections?: readonly string[];
}

export interface WorkContextReader {
  readBinding(
    threadId: ThreadId,
    options?: { aiWriteMode?: AiWriteMode },
  ): Promise<CurrentWorkBinding>;
  renderStanding(input: RenderStandingInput): Promise<RenderedWorkContext>;
}

export function workspaceFingerprintFor(input: {
  workId: string;
  draftId: string;
  work: Pick<Work, "handle" | "name" | "goal" | "status" | "archivedAt">;
  aiWriteMode: AiWriteMode;
  attachedSpaces: readonly { alias: string; mode: "read" | "edit" }[];
}): string {
  const payload = {
    workId: input.workId,
    draftId: input.draftId,
    work: {
      handle: input.work.handle,
      name: input.work.name,
      goal: normalizedGoal(input.work.goal),
      status: input.work.status,
      archived: isWorkArchived(input.work),
    },
    aiWriteMode: input.aiWriteMode,
    attachedSpaces: [...input.attachedSpaces]
      .map(({ alias, mode }) => ({ alias, mode }))
      .sort((a, b) => a.alias.localeCompare(b.alias)),
  };
  return hashWorkspaceState(payload);
}

function normalizedGoal(value: string | null): string | null {
  const normalized = (value ?? "").replace(/\r\n?/g, "\n").trim();
  return normalized || null;
}

function workIdentity(work: Pick<Work, "handle" | "name">): string {
  return `${work.handle ?? "none"} ${JSON.stringify(work.name)}`;
}

type ContextWork = Pick<Work, "handle" | "name" | "goal" | "status" | "archivedAt" | "isNoWork">;

function currentWorkLines(work: ContextWork): string[] {
  if (work.isNoWork) return ["Current Work: none"];
  const lines = [`Current Work: ${workIdentity(work)}`];
  const goal = normalizedGoal(work.goal);
  if (goal === null) lines.push("Goal: none");
  else if (!goal.includes("\n")) lines.push(`Goal: ${goal}`);
  else lines.push("Goal:", ...goal.split("\n").map((line) => `  ${line}`));
  const archived = isWorkArchived(work);
  if (archived) {
    lines.push(work.status ? `Status: ${work.status} (archived)` : "Status: archived");
  } else if (work.status !== null) {
    lines.push(`Status: ${work.status}`);
  }
  return lines;
}

function dirAddress(address: string): string {
  return address.endsWith("/") ? address : `${address}/`;
}

export function renderStandingText(input: {
  current: ContextWork;
  aiWriteMode: AiWriteMode;
  mayUnarchive?: boolean;
  rootThreadRef?: string;
  chatRef?: string;
  attachedSpaces?: readonly { alias: string; mode: "read" | "edit" }[];
  connections?: readonly string[];
}): string {
  const lineage = input.rootThreadRef
    ? dirAddress(
        formatAddress({
          mount: { kind: "scratch", owner: { kind: "chat", chatRef: input.rootThreadRef } },
          path: "",
        }),
      )
    : null;
  const workScratch = input.current.handle
    ? dirAddress(
        formatAddress({
          mount: { kind: "scratch", owner: { kind: "work", workHandle: input.current.handle } },
          path: "",
        }),
      )
    : null;
  const writeMode = input.aiWriteMode === "direct" ? "auto-apply" : "draft";
  const workSection = [
    ...currentWorkLines(input.current),
    `Write mode: ${writeMode}`,
    ...(lineage
      ? workScratch
        ? [
            `Scratch pad: ${workScratch} (this Work)`,
            `Earlier scratch pad (before this chat had a Work): ${lineage}`,
          ]
        : [`Scratch pad: ${lineage} (this chat lineage)`]
      : []),
    ...(input.chatRef
      ? [
          `Uploads: ${dirAddress(formatAddress({ mount: { kind: "uploads", chatRef: input.chatRef }, path: "" }))}`,
        ]
      : []),
  ].join("\n");
  const spacesSection = input.attachedSpaces?.length
    ? attachedSpacesInstruction(input.attachedSpaces)
    : undefined;
  const connectionsLine = input.connections?.length
    ? `Connections: ${input.connections.join(", ")} (use mcp_describe with a connection name to list its tools)`
    : undefined;
  return [workSection, spacesSection, connectionsLine].filter(Boolean).join("\n\n");
}

export function createWorkContextReader(deps: {
  threads: Pick<ThreadRepository, "findById" | "findByIdIncludingDeleted">;
  works: Pick<WorkRepository, "findById">;
  topPrimaryChats: TopPrimaryChatResolver;
  readChainPermission(threadId: ThreadId): Promise<AgentPermission>;
  listSpaceMounts?: (input: {
    spaceId: ProjectId;
    userId: UserId;
  }) => Promise<readonly { alias: string; mode: "read" | "edit" }[]>;
}): WorkContextReader {
  async function loadThreadAndWork(threadId: ThreadId, workBinding?: ThreadWorkBinding) {
    const thread = await deps.threads.findById(threadId);
    if (!thread || thread.deletedAt) throw new Error(`Thread unavailable: ${threadId}`);
    const workId = workBinding?.workId ?? thread.workId;
    if (!workId) throw new Error(`Thread primary Work is missing: ${threadId}`);
    const work = await deps.works.findById(workId);
    if (!work || workLifecycleState(work) === "deleted") {
      throw new Error(`Thread primary Work is unavailable: ${threadId}`);
    }
    const execution: ThreadExecutionContext = threadExecutionContext(
      work,
      workBinding ? { ...thread, draftId: workBinding.draftId } : thread,
    );
    return { thread, work, current: { projectId: thread.projectId, execution } };
  }

  return {
    async readBinding(threadId, options) {
      const { thread, work, current } = await loadThreadAndWork(threadId);
      const attachedSpaces = deps.listSpaceMounts
        ? await deps.listSpaceMounts({ spaceId: thread.projectId, userId: thread.userId })
        : [];
      return {
        ...current,
        workspaceFingerprint: workspaceFingerprintFor({
          workId: current.execution.scope.workId,
          draftId: current.execution.draftId,
          work,
          aiWriteMode: options?.aiWriteMode ?? thread.aiWriteMode,
          attachedSpaces,
        }),
      };
    },
    async renderStanding(input) {
      const [{ thread, work, current }, chat, permission] = await Promise.all([
        loadThreadAndWork(input.threadId, input.workBinding),
        deps.topPrimaryChats.resolveTopPrimaryChat(input.threadId),
        deps.readChainPermission(input.threadId),
      ]);
      const [root, attachedSpaces] = await Promise.all([
        deps.threads.findByIdIncludingDeleted(thread.rootThreadId),
        input.attachedSpaces !== undefined
          ? Promise.resolve(input.attachedSpaces)
          : deps.listSpaceMounts
            ? deps.listSpaceMounts({ spaceId: thread.projectId, userId: thread.userId })
            : Promise.resolve([]),
      ]);
      const aiWriteMode = input.aiWriteMode ?? thread.aiWriteMode;
      const workspaceFingerprint = workspaceFingerprintFor({
        workId: current.execution.scope.workId,
        draftId: current.execution.draftId,
        work,
        aiWriteMode,
        attachedSpaces,
      });
      return {
        text: renderStandingText({
          current: work,
          aiWriteMode,
          rootThreadRef: root?.ref ?? undefined,
          chatRef: chat?.chatRef,
          mayUnarchive: mayChangeWorks(permission),
          attachedSpaces,
          connections: input.connections,
        }),
        current: { ...current, workspaceFingerprint },
      };
    },
  };
}
