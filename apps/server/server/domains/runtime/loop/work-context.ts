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

export const WORKSPACE_CHANGED_NOTICE = "Your workspace changed: run standing for current details.";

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
  attachedSpaces?: readonly { alias: string; mode: "read" | "edit" }[];
  connectionsCatalogue?: string | null;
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

function currentWorkLines(
  work: Pick<Work, "handle" | "name" | "goal" | "status" | "archivedAt">,
): string[] {
  const identity = workIdentity(work);
  const status = work.status;
  const goal = normalizedGoal(work.goal);
  if (status === null && goal === null && !isWorkArchived(work))
    return [`${identity} (goal: none)`];
  const lines = [identity];
  if (status !== null) lines.push(`  status: ${status}`);
  if (goal === null) lines.push("  goal: none");
  else lines.push("  goal: |", ...goal.split("\n").map((line) => `    ${line}`));
  return lines;
}

export function describeWriteMode(input: {
  mode: AiWriteMode;
  archived: boolean;
  mayUnarchive: boolean;
  noWork: boolean;
}): { label: string; instructions: string[] } {
  if (input.archived) {
    if (!input.mayUnarchive) {
      return {
        label: "archived",
        instructions: [
          "This Work's .meridian/scratch/ is frozen and your permission is read, so you can't change any file here.",
        ],
      };
    }
    if (input.mode === "direct") {
      return {
        label: "archived in auto-apply",
        instructions: [
          "Changes outside .meridian/scratch/ are written straight into the writer's documents, but this Work's .meridian/scratch/ and any drafts it kept are frozen. To change those, unarchive it with work unarchive.",
        ],
      };
    }
    return {
      label: "archived in draft mode",
      instructions: [
        "This Work's drafts and .meridian/scratch/ are frozen. Changes to account files under ~/.mars/ and ~/.meridian/ still land live. Use `work unarchive` to edit this Work's drafts or notes. In auto-apply, changes outside .meridian/scratch/ land live, and this Work's drafts stay frozen.",
      ],
    };
  }
  if (input.mode === "direct")
    return {
      label: "auto-apply",
      instructions: ["Your changes are written straight into the writer's documents."],
    };
  return {
    label: "draft mode",
    instructions: [
      "Changes wait in this chat's draft (including ~/spaces/me/ and editable attachments) until the writer applies or discards them. ~/.mars/, ~/.meridian/, and .meridian/scratch/ stay live. " +
        (input.noWork
          ? "Forks and subagents share this draft; handoff starts a new one."
          : "Only chats on this draft share and see its changes."),
    ],
  };
}

function writeModeLines(input: Parameters<typeof describeWriteMode>[0]): string[] {
  const { label, instructions } = describeWriteMode(input);
  const [first, ...rest] = instructions;
  return [`  writes: ${label}. ${first}`, ...rest.map((line) => `  ${line}`)];
}

type ContextWork = Pick<Work, "handle" | "name" | "goal" | "status" | "archivedAt" | "isNoWork">;

function currentLines(work: ContextWork, writes: string[]): string[] {
  if (work.isNoWork) return ["Work: none", ...writes];
  const [identity, ...detailLines] = currentWorkLines(work);
  return [`Work: ${identity}`, ...writes, ...detailLines];
}

export function renderStandingText(input: {
  current: ContextWork;
  aiWriteMode: AiWriteMode;
  mayUnarchive: boolean;
  rootThreadRef?: string;
  chatRef?: string;
  attachedSpaces?: readonly { alias: string; mode: "read" | "edit" }[];
  connectionsCatalogue?: string | null;
}): string {
  const lineage = input.rootThreadRef
    ? formatAddress({
        mount: { kind: "scratch", owner: { kind: "chat", chatRef: input.rootThreadRef } },
        path: "",
      })
    : null;
  const workScratch = input.current.handle
    ? formatAddress({
        mount: { kind: "scratch", owner: { kind: "work", workHandle: input.current.handle } },
        path: "",
      })
    : null;
  const writes = writeModeLines({
    mode: input.aiWriteMode,
    archived: isWorkArchived(input.current),
    mayUnarchive: input.mayUnarchive,
    noWork: input.current.isNoWork,
  });
  const workSection = [
    ...currentLines(input.current, writes),
    ...(lineage
      ? [
          workScratch
            ? `  .meridian/scratch/ = ${workScratch} (this Work). Earlier No Work notes: ${lineage}.`
            : `  .meridian/scratch/ = ${lineage} (shared with forks and subagents). A handoff starts fresh notes.`,
          "  Rebinding never moves notes.",
        ]
      : []),
    ...(input.chatRef
      ? [
          `  .meridian/uploads/ = ${formatAddress({ mount: { kind: "uploads", chatRef: input.chatRef }, path: "" })} (this chat).`,
        ]
      : []),
  ].join("\n");
  const spacesSection = input.attachedSpaces?.length
    ? attachedSpacesInstruction(input.attachedSpaces)
    : undefined;
  return [workSection, spacesSection, input.connectionsCatalogue || undefined]
    .filter(Boolean)
    .join("\n\n");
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
      const root = await deps.threads.findByIdIncludingDeleted(thread.rootThreadId);
      return {
        text: renderStandingText({
          current: work,
          aiWriteMode: thread.aiWriteMode,
          rootThreadRef: root?.ref ?? undefined,
          chatRef: chat?.chatRef,
          mayUnarchive: mayChangeWorks(permission),
          attachedSpaces: input.attachedSpaces,
          connectionsCatalogue: input.connectionsCatalogue,
        }),
        current,
      };
    },
  };
}
