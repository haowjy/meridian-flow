import type { DocumentVersion } from "@meridian/agent-edit";
import type { ProjectId, ThreadId } from "@meridian/contracts/runtime";
import type { Thread, ThreadWorkBinding } from "@meridian/contracts/threads";
import type { ResolvedWorkAuthority, Work, WorkHandle } from "@meridian/contracts/works";
import type { FileDestination } from "../file-policy/index.js";
import type { ProjectWorkAuthorityResolver, WorkRepository } from "../projects/index.js";
import {
  type ThreadRepository,
  type TopPrimaryChatResolver,
  threadExecutionContext,
} from "../threads/index.js";
import { scratchOwnerFor } from "../tree/index.js";
import type { ChatUploadsOwners } from "./chat-uploads-owners.js";
import type { ContextPort, UploadsOwner } from "./ports/context-port.js";
import type { UnifiedContextPortFactory } from "./unified-context-port-factory.js";

export interface ThreadContextResolution {
  thread: Thread;
  primaryWorkId: string | null;
  primaryWork: Work | null;
  workAuthorities: ReadonlyMap<WorkHandle, ResolvedWorkAuthority>;
  primaryWorkAuthority: ResolvedWorkAuthority | null;
  scratchLineages?: import("../tree/index.js").ScratchLineages;
  scratchOwner?: import("../tree/index.js").ScratchOwner;
  uploadsOwner: UploadsOwner | null;
  uploadChats?: ChatUploadsOwners;
}

export interface ThreadContextResolutionDeps {
  scratchLineages?: import("../tree/index.js").ScratchLineages;
  topPrimaryChats: TopPrimaryChatResolver;
  uploadChats?: ChatUploadsOwners;
  threads: Pick<ThreadRepository, "findById">;
  works: Pick<WorkRepository, "findById">;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
}

export async function resolveThreadContext(
  deps: ThreadContextResolutionDeps,
  threadId: string,
): Promise<ThreadContextResolution | null> {
  const thread = await deps.threads.findById(threadId);
  return thread ? resolveThreadContextFor(deps, thread) : null;
}

export async function resolveRetainedThreadContext(
  deps: Omit<ThreadContextResolutionDeps, "threads"> & {
    threads: Pick<ThreadRepository, "findByIdIncludingDeleted">;
  },
  threadId: string,
  workBinding?: ThreadWorkBinding,
): Promise<ThreadContextResolution | null> {
  const thread = await deps.threads.findByIdIncludingDeleted(threadId);
  return thread?.project && !thread.project.deletedAt
    ? resolveThreadContextFor(
        deps,
        workBinding
          ? {
              ...thread,
              workId: workBinding.workId,
              draftId: workBinding.draftId,
              aiWriteMode: workBinding.aiWriteMode,
            }
          : thread,
      )
    : null;
}

async function resolveThreadContextFor(
  deps: Omit<ThreadContextResolutionDeps, "threads">,
  thread: Thread,
): Promise<ThreadContextResolution> {
  const primaryWorkId = thread.workId;
  const [workAuthorities, topChat, primaryWorkAuthority, primaryWork] = await Promise.all([
    resolvedAuthorities(deps, thread.projectId),
    deps.topPrimaryChats.resolveTopPrimaryChat(thread.id),
    primaryWorkId ? deps.workAuthorityResolver.byId(thread.projectId, primaryWorkId) : null,
    primaryWorkId ? deps.works.findById(primaryWorkId) : null,
  ]);
  return {
    thread,
    uploadChats: deps.uploadChats,
    uploadsOwner: topChat ? { chatId: topChat.chatId, chatRef: topChat.chatRef } : null,
    scratchLineages: deps.scratchLineages,
    ...(primaryWork ? { scratchOwner: scratchOwnerFor(thread, primaryWork) } : {}),
    primaryWorkId,
    primaryWork,
    workAuthorities,
    primaryWorkAuthority,
  };
}

export function contextPortForThread(
  contextPorts: UnifiedContextPortFactory,
  resolution: ThreadContextResolution,
  options: {
    version?: DocumentVersion;
    writeMode?: Thread["aiWriteMode"];
    destination?: FileDestination;
  } = {},
): ContextPort {
  const authority = resolution.primaryWorkAuthority;
  if (!authority) throw new Error(`Thread ${resolution.thread.id} has no primary Work`);
  const owner = { id: authority.workId, isNoWork: authority.workHandle === null };
  const execution = threadExecutionContext(
    { id: authority.workId, handle: authority.workHandle },
    options.writeMode
      ? { draftId: resolution.thread.draftId, aiWriteMode: options.writeMode }
      : resolution.thread,
  );
  return contextPorts.forWork(
    authority,
    resolution.thread.projectId,
    resolution.thread.userId,
    resolution.workAuthorities,
    {
      scratchOwner: scratchOwnerFor(resolution.thread, owner),
      ...(resolution.uploadsOwner ? { uploadsOwner: resolution.uploadsOwner } : {}),
      threadId: resolution.thread.id,
      draftOwner: execution.draftId
        ? {
            draftId: execution.draftId,
            handle: authority.workHandle,
          }
        : null,
      writeMode: execution.aiWriteMode,
      ...(options.destination ? { destination: options.destination } : {}),
      ...(options.version ? { version: options.version } : {}),
    },
  );
}

export interface ProjectBrowseContextPortDeps {
  contextPorts: UnifiedContextPortFactory;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
}

async function resolvedAuthorities(
  deps: Pick<ProjectBrowseContextPortDeps, "workAuthorityResolver">,
  projectId: string,
): Promise<Map<WorkHandle, ResolvedWorkAuthority>> {
  const resolved = await deps.workAuthorityResolver.listForProject(projectId as ProjectId);
  return new Map(
    resolved
      .filter(
        (value): value is ResolvedWorkAuthority & { workHandle: WorkHandle } =>
          value.workHandle !== null,
      )
      .map((value) => [value.workHandle, value]),
  );
}

export async function contextPortForProjectAuthorities(input: {
  deps: ProjectBrowseContextPortDeps;
  projectId: string;
  userId: string;
  workIds: ReadonlySet<string>;
  primaryWorkId?: string | null;
}): Promise<ContextPort | null> {
  if (input.primaryWorkId && !input.workIds.has(input.primaryWorkId)) return null;
  const [resolved, workAuthorities] = await Promise.all([
    Promise.all(
      [...input.workIds].map(async (workId) => {
        const authority = await input.deps.workAuthorityResolver.byId(input.projectId, workId);
        return [workId, authority] as const;
      }),
    ),
    resolvedAuthorities(input.deps, input.projectId),
  ]);
  if (resolved.some(([, authority]) => !authority)) return null;
  const primaryAuthority = resolved.find(([workId]) => workId === input.primaryWorkId)?.[1];
  if (!primaryAuthority) {
    return input.deps.contextPorts.forProject(input.projectId, input.userId, workAuthorities);
  }
  return input.deps.contextPorts.forWork(
    primaryAuthority,
    input.projectId,
    input.userId,
    workAuthorities,
  );
}

export async function contextPortForProjectBrowse(input: {
  deps: ProjectBrowseContextPortDeps;
  projectId: string;
  userId: string;
  workId?: string | null;
  rootThreadId?: string | null;
  chatId?: string | null;
}): Promise<ContextPort | null> {
  if (input.chatId) {
    if (input.workId || input.rootThreadId) return null;
    const [workAuthorities, chat] = await Promise.all([
      resolvedAuthorities(input.deps, input.projectId),
      input.deps.contextPorts.topPrimaryChats.resolveTopPrimaryChat(input.chatId as ThreadId),
    ]);
    return input.deps.contextPorts.forProject(
      input.projectId,
      input.userId,
      workAuthorities,
      undefined,
      { chatId: input.chatId, chatRef: chat?.chatRef ?? null },
    );
  }
  if (input.rootThreadId) {
    if (input.workId) return null;
    const lineage = await input.deps.contextPorts.lineages.byId(
      input.projectId,
      input.rootThreadId,
    );
    if (!lineage) return null;
    return input.deps.contextPorts.forProject(
      input.projectId,
      input.userId,
      await resolvedAuthorities(input.deps, input.projectId),
      lineage,
    );
  }
  const workIds = new Set(input.workId ? [input.workId] : []);
  return contextPortForProjectAuthorities({
    ...input,
    workIds,
    primaryWorkId: input.workId,
  });
}
