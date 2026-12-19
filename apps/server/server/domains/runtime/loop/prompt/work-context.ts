import type { DraftId, WorkId } from "@meridian/contracts";
import { formatAddress, PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import { modelDraftLabel, type WorkDraft } from "@meridian/contracts/drafts";
import { formatHandleLabel } from "@meridian/contracts/handles";
import type { ProjectId, ThreadId, UserId } from "@meridian/contracts/runtime";
import type { ThreadWorkBinding } from "@meridian/contracts/threads";
import {
  isWorkArchived,
  type ThreadExecutionContext,
  type Work,
  workLifecycleState,
} from "@meridian/contracts/works";
import type { WorkRepository } from "../../../projects/index.js";
import {
  hashWorkspaceState,
  type ThreadRepository,
  type TopPrimaryChatResolver,
  threadExecutionContext,
} from "../../../threads/index.js";
import { attachedSpacesInstruction } from "./system-instructions/runtime-uris.js";

export interface CurrentWorkBinding {
  projectId: ProjectId;
  execution: ThreadExecutionContext;
  workArchived?: boolean;
  workspaceFingerprint?: string;
  draftLabel?: string | null;
}

export interface RenderWorkspaceInput {
  threadId: ThreadId;
  workBinding?: ThreadWorkBinding;
  connections?: readonly string[];
}

export interface WorkContextReader {
  readBinding(threadId: ThreadId, workBinding?: ThreadWorkBinding): Promise<CurrentWorkBinding>;
  renderWorkspace(input: RenderWorkspaceInput): Promise<string>;
}

export type ContextWorkDraft = Pick<
  WorkDraft,
  "id" | "number" | "name" | "pendingDocumentCount" | "pendingFolderCount"
>;

export interface SpaceInstructionEntry {
  address: string;
  content: string;
}

export function workspaceFingerprintFor(input: {
  workId: string;
  draftId: string | null;
  workDrafts?: readonly ContextWorkDraft[];
  work: Pick<Work, "handle" | "name" | "goal" | "status" | "archivedAt">;
  attachedSpaces: readonly { alias: string; mode: "read" | "edit" }[];
}): string {
  const payload = {
    workId: input.workId,
    draftId: input.draftId,
    // Hash structural draft identity, not volatile pending counts, so editing a draft doesn't
    // trigger a workspace-changed turn after every document edit.
    workDrafts: input.workDrafts?.map(({ id, number, name }) => ({ id, number, name })),
    work: {
      handle: input.work.handle,
      name: input.work.name,
      goal: normalizedGoal(input.work.goal),
      status: input.work.status,
      archived: isWorkArchived(input.work),
    },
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

type ContextWork = Pick<Work, "handle" | "name" | "goal" | "status" | "archivedAt" | "isNoWork">;

function currentWorkLines(work: ContextWork): string[] {
  if (work.isNoWork) return ["Not in a Work"];
  const title = work.handle ? formatHandleLabel(work.handle, work.name) : JSON.stringify(work.name);
  const lines = [`Current Work: ${title}`];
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

export function formatDividerDraftLabel(
  draft: Pick<WorkDraft, "number" | "name"> | undefined,
): string | null {
  if (!draft) return null;
  return draft.name ? `Draft ${draft.number} — ${draft.name}` : `Draft ${draft.number}`;
}

export function writeTargetLine(draftLabel: string | null, archived = false): string {
  if (archived) {
    return draftLabel
      ? `Write target: ${draftLabel} (this Work is archived: edits wait for review in this draft and scratch notes are kept, both out of sight until the writer unarchives it; .mars/, ~/.mars/ and ~/.meridian/ stay live)`
      : "Write target: Auto-apply, diverted to a draft while this Work is archived (edits wait for review and scratch notes are kept, both out of sight until the writer unarchives it; .mars/, ~/.mars/ and ~/.meridian/ stay live)";
  }
  return draftLabel
    ? `Write target: ${draftLabel} (edits wait in this draft until the writer applies or discards them; .mars/, .meridian/scratch/, ~/.mars/ and ~/.meridian/ stay live)`
    : "Write target: Auto-apply (edits land live)";
}

function dirAddress(address: string): string {
  return address.endsWith("/") ? address : `${address}/`;
}

export function renderWorkspaceText(input: {
  current: ContextWork;
  workDrafts?: readonly ContextWorkDraft[];
  draftId?: DraftId | null;
  rootThreadRef?: string;
  chatRef?: string;
  attachedSpaces?: readonly { alias: string; mode: "read" | "edit" }[];
  connections?: readonly string[];
  instructions?: readonly SpaceInstructionEntry[];
}): string {
  const workScratch = input.current.handle
    ? dirAddress(
        formatAddress({
          mount: { kind: "scratch", owner: { kind: "work", workHandle: input.current.handle } },
          path: "",
        }),
      )
    : null;
  const lineage =
    !workScratch && input.rootThreadRef
      ? dirAddress(
          formatAddress({
            mount: { kind: "scratch", owner: { kind: "chat", chatRef: input.rootThreadRef } },
            path: "",
          }),
        )
      : null;
  const workSection = [
    ...currentWorkLines(input.current),
    ...(input.workDrafts?.length
      ? [
          `Drafts: ${input.workDrafts
            .map((draft) => {
              const pending = draft.pendingDocumentCount + draft.pendingFolderCount;
              const notes = [
                draft.id === input.draftId ? "current" : null,
                `${pending} pending`,
              ].filter((note): note is string => note !== null);
              return `${modelDraftLabel(draft)} (${notes.join(", ")})`;
            })
            .join(", ")}`,
        ]
      : []),
    writeTargetLine(
      input.draftId
        ? (() => {
            const matched = input.workDrafts?.find((draft) => draft.id === input.draftId);
            return matched ? modelDraftLabel(matched) : "Draft";
          })()
        : null,
      isWorkArchived(input.current),
    ),
    ...(workScratch
      ? [`Scratch pad: ${workScratch} (current Work)`]
      : lineage
        ? [`Scratch pad: ${lineage} (this chat's)`]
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
  const instructionsSection = [
    "Instructions: these are the writer's standing instructions (`~/spaces/me/AGENTS.md` and this Space's `AGENTS.md`), as they stood when this section was sent. " +
      "An `AGENTS.md` inside any folder of this Space or `~/spaces/me/`, or anywhere in an attached Space (`~/spaces/<alias>/AGENTS.md` and its subfolders), loads automatically the first time you access a document there. " +
      "Where instructions disagree, more specific scope wins (`~/spaces/me/AGENTS.md` → this Space's `AGENTS.md` → outer folders → inner folders; and for an attached Space, its root `AGENTS.md` → outer folders → inner folders). " +
      "Later edits to any `AGENTS.md` are not resent: an edit you make yourself holds from the moment you make it.\n" +
      'When the writer states a lasting preference ("from now on", "always", "never"), record it with an ordinary edit (add it without rewriting earlier text, create the file if missing, say so in one line): ' +
      "general style or habits (voice, words to avoid, how to talk to them) in `~/spaces/me/AGENTS.md` (if attached); " +
      "Space-wide specifics (characters, setting, conventions) in `AGENTS.md`; " +
      "rules for one folder or an attached Space in that folder's `AGENTS.md` (for example `chapters/AGENTS.md`, or `~/spaces/<alias>/AGENTS.md` if editable). Skip one-off requests or guesses.",
    ...(input.instructions?.length
      ? input.instructions.map(({ address, content }) => `## ${address}\n${content}`)
      : ["No `AGENTS.md` files yet (create `~/spaces/me/AGENTS.md` or `AGENTS.md` when needed)."]),
  ].join("\n\n");
  return [workSection, spacesSection, connectionsLine, instructionsSection]
    .filter(Boolean)
    .join("\n\n");
}

export function createWorkContextReader(deps: {
  threads: Pick<ThreadRepository, "findById" | "findByIdIncludingDeleted">;
  works: Pick<WorkRepository, "findById">;
  topPrimaryChats: TopPrimaryChatResolver;
  listDrafts(workId: WorkId): Promise<readonly ContextWorkDraft[]>;
  listSpaceMounts?: (input: {
    spaceId: ProjectId;
    userId: UserId;
  }) => Promise<readonly { alias: string; mode: "read" | "edit"; targetSpaceId: ProjectId }[]>;
  readInstructions?: (input: {
    spaceId: ProjectId;
    personalSpaceId?: ProjectId;
  }) => Promise<readonly SpaceInstructionEntry[]>;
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
    const execution: ThreadExecutionContext = threadExecutionContext(work, workBinding ?? thread);
    return { thread, work, current: { projectId: thread.projectId, execution } };
  }

  async function loadAttachedSpaces(thread: { projectId: ProjectId; userId: UserId }) {
    return (
      (await deps.listSpaceMounts?.({ spaceId: thread.projectId, userId: thread.userId })) ?? []
    );
  }

  async function loadSpaces(thread: { projectId: ProjectId; userId: UserId }) {
    const attachedSpaces = await loadAttachedSpaces(thread);
    const instructions = await deps.readInstructions?.({
      spaceId: thread.projectId,
      personalSpaceId: attachedSpaces.find(({ alias }) => alias === PERSONAL_SPACE_ALIAS)
        ?.targetSpaceId,
    });
    return { attachedSpaces, instructions };
  }

  return {
    async readBinding(threadId, workBinding) {
      const { thread, work, current } = await loadThreadAndWork(threadId, workBinding);
      const [attachedSpaces, workDrafts] = await Promise.all([
        loadAttachedSpaces(thread),
        work.isNoWork ? undefined : deps.listDrafts(work.id),
      ]);
      const matchedDraft = current.execution.draftId
        ? workDrafts?.find((draft) => draft.id === current.execution.draftId)
        : undefined;
      return {
        ...current,
        workArchived: isWorkArchived(work),
        draftLabel: formatDividerDraftLabel(matchedDraft),
        workspaceFingerprint: workspaceFingerprintFor({
          workId: current.execution.scope.workId,
          draftId: current.execution.draftId,
          work,
          workDrafts,
          attachedSpaces,
        }),
      };
    },
    async renderWorkspace(input) {
      const [{ thread, work, current }, chat] = await Promise.all([
        loadThreadAndWork(input.threadId, input.workBinding),
        deps.topPrimaryChats.resolveTopPrimaryChat(input.threadId),
      ]);
      const [root, { attachedSpaces, instructions }, workDrafts] = await Promise.all([
        work.handle
          ? Promise.resolve(null)
          : deps.threads.findByIdIncludingDeleted(thread.rootThreadId),
        loadSpaces(thread),
        work.isNoWork ? undefined : deps.listDrafts(work.id),
      ]);
      return renderWorkspaceText({
        current: work,
        workDrafts,
        draftId: current.execution.draftId,
        rootThreadRef: root?.ref ?? undefined,
        chatRef: chat?.chatRef,
        attachedSpaces,
        connections: input.connections,
        instructions,
      });
    },
  };
}
