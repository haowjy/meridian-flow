import { formatAddress } from "@meridian/contracts/address";
import type { AgentPermission } from "@meridian/contracts/agents";
import type { ProjectId, ThreadId } from "@meridian/contracts/runtime";
import {
  type AiWriteMode,
  isWorkArchived,
  type ThreadExecutionContext,
  type Work,
  workLifecycleState,
} from "@meridian/contracts/works";
import type { WorkRepository } from "../../projects/index.js";
import {
  hashWorkContext,
  type ThreadRepository,
  type TopPrimaryChatResolver,
  threadExecutionContext,
} from "../../threads/index.js";
import { mayChangeWorks } from "./permissions/action-policy.js";

export interface RenderedWorkContext {
  text: string;
  hash?: string;
  writeModeNotice?: string;
  current: { projectId: ProjectId; execution: ThreadExecutionContext };
}

export { hashWorkContext };

export function workContextHashOf(workContext: RenderedWorkContext): string {
  return workContext.hash ?? hashWorkContext(workContext.text);
}

export function writeModeSwitchNotice(
  work: Pick<Work, "archivedAt" | "isNoWork">,
  mode: AiWriteMode,
  mayUnarchive: boolean,
): string {
  const modeText = describeWriteMode({
    mode,
    archived: isWorkArchived(work),
    mayUnarchive,
    noWork: work.isNoWork,
  }).instructions.join(" ");
  return mode === "direct"
    ? `The writer switched this chat to auto-apply. ${modeText} Drafts you already wrote stay for the writer to review.`
    : `The writer switched this chat to draft mode. ${modeText}`;
}

export function writeModeNoticeOf(workContext: RenderedWorkContext): string {
  return (
    workContext.writeModeNotice ??
    writeModeSwitchNotice(
      { archivedAt: null, isNoWork: false },
      workContext.current.execution.aiWriteMode,
      false,
    )
  );
}

export interface WorkContextReader {
  renderForThread(threadId: ThreadId): Promise<RenderedWorkContext>;
}

function promptText(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function normalizedGoal(value: string | null): string | null {
  const normalized = (value ?? "").replace(/\r\n?/g, "\n").trim();
  return normalized || null;
}

function renderedGoal(value: string | null): string | null {
  const normalized = normalizedGoal(value);
  return normalized ? promptText(normalized) : null;
}

function workIdentity(work: Pick<Work, "handle" | "name">): string {
  return `${promptText(work.handle ?? "none")} ${JSON.stringify(promptText(work.name))}`;
}

function currentWorkLines(
  work: Pick<Work, "handle" | "name" | "goal" | "status" | "archivedAt">,
): string[] {
  const identity = workIdentity(work);
  const status = work.status;
  const goal = renderedGoal(work.goal);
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
  if (work.isNoWork) return ["current: none", ...writes];
  const [identity, ...detailLines] = currentWorkLines(work);
  return [`current: ${identity}`, ...writes, ...detailLines];
}

export function renderWorkContext(input: {
  current: ContextWork;
  aiWriteMode: AiWriteMode;
  mayUnarchive: boolean;
  rootThreadRef?: string;
  chatRef?: string;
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
  return [
    "<work_context>",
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
    "</work_context>",
  ].join("\n");
}

export function createWorkContextReader(deps: {
  threads: Pick<ThreadRepository, "findById" | "findByIdIncludingDeleted">;
  works: Pick<WorkRepository, "findById">;
  topPrimaryChats: TopPrimaryChatResolver;
  readChainPermission(threadId: ThreadId): Promise<AgentPermission>;
}): WorkContextReader {
  return {
    async renderForThread(threadId) {
      const thread = await deps.threads.findById(threadId);
      if (!thread || thread.deletedAt) throw new Error(`Thread unavailable: ${threadId}`);
      const [current, chat, root, permission] = await Promise.all([
        (async () => {
          if (!thread.workId) throw new Error(`Thread primary Work is missing: ${threadId}`);
          const work = await deps.works.findById(thread.workId);
          if (!work || workLifecycleState(work) === "deleted") {
            throw new Error(`Thread primary Work is unavailable: ${threadId}`);
          }
          return work;
        })(),
        deps.topPrimaryChats.resolveTopPrimaryChat(threadId),
        deps.threads.findByIdIncludingDeleted(thread.rootThreadId),
        deps.readChainPermission(threadId),
      ]);
      const execution: ThreadExecutionContext = threadExecutionContext(current, thread);
      const mayUnarchive = mayChangeWorks(permission);
      const common = {
        current,
        rootThreadRef: root?.ref ?? undefined,
        chatRef: chat?.chatRef,
        mayUnarchive,
      };
      // Normalize aiWriteMode out of the hash so a plain write-mode switch doesn't
      // also emit a redundant work_context turn; archive/permission/goal/binding still change it.
      const hash = hashWorkContext(renderWorkContext({ ...common, aiWriteMode: "direct" }));
      return {
        text: renderWorkContext({ ...common, aiWriteMode: thread.aiWriteMode }),
        hash,
        writeModeNotice: writeModeSwitchNotice(current, thread.aiWriteMode, mayUnarchive),
        current: { projectId: thread.projectId, execution },
      };
    },
  };
}
