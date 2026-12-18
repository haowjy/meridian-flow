import type {
  DocumentAddress,
  DocumentVersion,
  DocumentView,
  WriteErrorStatus,
} from "@meridian/agent-edit/integration";
import { modelResult, splitDocumentFile } from "@meridian/agent-edit/integration";
import type { DraftId, ResponseAuthorship, UserId, WorkId } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { AgentPermission } from "@meridian/contracts/agents";
import {
  type MeridianError,
  meridianErrorFromStructuredToolOutput,
  meridianErrorFromTool,
} from "@meridian/contracts/errors";
import type { DocumentRevisionEvidence } from "@meridian/contracts/protocol";
import { PROJECT_CONTEXT_TREE_SCHEMES, sourceAddress } from "@meridian/contracts/protocol";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { JsonValue, ThreadWorkBinding } from "@meridian/contracts/threads";
import type { ThreadExecutionContext } from "@meridian/contracts/works";
import type {
  AgentEditAccess,
  CollabDrafts,
  DocumentProjectionRefresher,
  ModelEvidence,
} from "../../domains/collab/index.js";
import type { Comments } from "../../domains/comments/index.js";
import {
  contextPortForThread,
  resolveRetainedThreadContext,
  type ThreadContextResolution,
} from "../../domains/context/context-port-resolution.js";
import { type ChatUploads, joinPath } from "../../domains/context/index.js";
import type { ContextError, ContextPort } from "../../domains/context/ports/context-port.js";
import type { UnifiedContextPortFactory } from "../../domains/context/unified-context-port-factory.js";
import type { AgentChain, FileAccess, Principal } from "../../domains/file-policy/index.js";
import type { EventSink } from "../../domains/observability/index.js";
import type { createAgentCommands, PackageWorkspace } from "../../domains/packages/index.js";
import type { ProjectWorkAuthorityResolver, WorkRepository } from "../../domains/projects/index.js";
import {
  type SandboxHost,
  type SandboxTaskManager,
  SKILLS_URI_ROOT,
  type SkillFilesDeps,
  type ThreadControls,
} from "../../domains/runtime/index.js";
import type { ObjectRelease, ObjectStorePort } from "../../domains/storage/index.js";
import type {
  ThreadRepositories,
  ThreadRepository,
  ThreadWorksRepository,
} from "../../domains/threads/index.js";
import { threadExecutionContext } from "../../domains/threads/index.js";
import type { DocumentRemovals } from "../../domains/tree/ports/document-removal.js";
import type { DocumentTrash } from "../../domains/tree/ports/document-trash.js";
import type { DraftReferenceResolution } from "../../shared/chat-drafts.js";
import { agentPrincipal } from "./file-access.js";
import type { BashRunner } from "./mini-bash-fs.js";

export interface ToolWiringDeps {
  comments: Comments;
  documentView: DocumentView;
  threads: ThreadRepository;
  contextPorts: UnifiedContextPortFactory;
  documentSync: AgentEditAccess & DocumentProjectionRefresher;
  threadWorks: Pick<ThreadWorksRepository, "setPlacement">;
  works: WorkRepository;
  workAuthorityResolver: ProjectWorkAuthorityResolver;
  controls: Pick<ThreadControls, "enqueueControl">;
  transaction: ThreadRepositories["transaction"];
  // `threadIds` must be parents first (`parentsFirst`), or a Stop deadlocks against cancellation
  stopThreads(threadIds: readonly ThreadId[]): Promise<void>;
  drafts: Pick<CollabDrafts, "draftReview" | "workDrafts">;
  packageWorkspace: Pick<PackageWorkspace, "savePackage">;
  agentCommands: ReturnType<typeof createAgentCommands>;
  resolveDraftReference(input: {
    workId: WorkId | null | undefined;
    currentDraftId: DraftId | null;
    reference: string | number;
  }): Promise<DraftReferenceResolution>;
  resolveOrCreateWorkDraft?(input: {
    workId: WorkId;
    projectId: string;
    userId: string;
  }): Promise<DraftId | null>;
  eventSink: EventSink;
  objectStore: ObjectStorePort;
  release: ObjectRelease;
  fileAccess: Pick<
    FileAccess,
    "authorize" | "authorizeAt" | "confirmEdit" | "listAccess" | "historyAccess"
  >;
  documentRemovals: DocumentRemovals;
  chatUploads?: Pick<ChatUploads, "convertedSiblings">;
  documentTrash: Pick<DocumentTrash, "retained">;
  agentRevisions: SkillFilesDeps["agentRevisions"];
  agentCatalog: SkillFilesDeps["agentCatalog"];
  readAgentChain(threadId: ThreadId): Promise<AgentChain>;
  readChainPermission(threadId: ThreadId): Promise<AgentPermission>;
  shownLinks: Pick<ModelEvidence, "forDocument">;
  bashRunner: BashRunner;
  sandboxHost?: SandboxHost;
  sandboxTaskManager?: SandboxTaskManager;
  isSubscribed?: (userId: UserId) => Promise<boolean>;
}

export type ToolErrorOutput = { isError: true; output: MeridianError };
export type WriteToolErrorOutput = {
  isError: true;
  output: ReturnType<typeof modelResult>;
};
export type ResolvedDocumentAddress = DocumentAddress & { uri: string; created?: boolean };

export type ResolvedModelContextPort = {
  resolution: ThreadContextResolution;
  port: ContextPort;
};

export interface ToolCall {
  execution: ThreadExecutionContext;
  context: ResolvedModelContextPort;
  principal: Principal;
}

export function toolError(
  error: ContextError | ({ message: string; code?: string } & Record<string, unknown>),
): ToolErrorOutput {
  if ("code" in error && typeof error.code === "string") {
    return { isError: true, output: meridianErrorFromStructuredToolOutput(error as JsonValue) };
  }
  return { isError: true, output: meridianErrorFromTool(error.message) };
}

export function writeToolError(
  command: Parameters<typeof modelResult>[0]["command"],
  message: string,
  status: WriteErrorStatus = "invalid_write",
  payload: { path?: string } = {},
): WriteToolErrorOutput {
  return {
    isError: true,
    output: modelResult({ command, status, payload: { ...payload, message } }),
  };
}

export function isToolError(value: unknown): value is ToolErrorOutput | WriteToolErrorOutput {
  return (
    typeof value === "object" &&
    value !== null &&
    "isError" in value &&
    (value as { isError?: boolean }).isError === true
  );
}

export async function resolveToolCall(
  deps: ToolWiringDeps,
  operation: string,
  ctx: { threadId: string; responseIdentity?: ResponseAuthorship; workBinding?: ThreadWorkBinding },
  version?: DocumentVersion,
  draftIdOverride?: DraftId | null,
): Promise<ToolCall | ToolErrorOutput> {
  const resolution = await resolveRetainedThreadContext(
    {
      ...deps,
      scratchLineages: deps.contextPorts.lineages,
      topPrimaryChats: deps.contextPorts.topPrimaryChats,
      uploadChats: deps.contextPorts.chats,
    },
    ctx.threadId,
    ctx.workBinding,
  );
  if (!resolution) return toolError({ message: operationFailed(operation, "thread_not_found") });

  const { primaryWork, primaryWorkAuthority, thread } = resolution;
  if (!primaryWork || !primaryWorkAuthority)
    return toolError({
      code: "work_unavailable",
      message: operationFailed(operation, "work_unavailable"),
    });

  const execution = threadExecutionContext(
    primaryWork,
    draftIdOverride !== undefined ? { draftId: draftIdOverride } : thread,
  );
  const context = {
    resolution,
    port: contextPortForThread(deps.contextPorts, resolution, {
      ...(version ? { version } : {}),
      draftId: execution.draftId,
    }),
  };
  return { execution, context, principal: await agentPrincipal(deps, context, execution) };
}

export function operationFailed(operation: string, reason: string): string {
  return `${operation} failed (${reason}).`;
}

const roots = [
  ...PROJECT_CONTEXT_TREE_SCHEMES.map((scheme) =>
    joinPath(sourceAddress(scheme, "").normalized, ""),
  ),
  SKILLS_URI_ROOT,
].join(", ");

export function contextErrorMessage(
  operation: string,
  error: ContextError,
  missingFolderAt?: string,
): string {
  switch (error.code) {
    case "invalid_uri":
      if (error.unknownScheme !== undefined)
        return `Unknown scheme "${error.unknownScheme}". Use a path under one of these folders: ${roots}.`;
      return error.reason;
    case "not_found":
      return (
        error.message ??
        (missingFolderAt === undefined
          ? operationFailed(operation, error.code)
          : `No folder at ${missingFolderAt}. Writing a file under this path creates the folder.`)
      );
    case "permission_denied":
      return `This operation isn't allowed at ${error.uri}. Use ls to check the available paths.`;
    default:
      return (
        ("message" in error ? error.message : undefined) ?? operationFailed(operation, error.code)
      );
  }
}

export function contextToolError(
  operation: string,
  error: ContextError,
  missingFolderAt?: string,
): ToolErrorOutput {
  return toolError({
    code: error.code,
    message: contextErrorMessage(operation, error, missingFolderAt),
    details: error,
  });
}

export function documentRevisionMetadata(
  address: ResolvedDocumentAddress,
  revision: DocumentRevisionEvidence["revision"],
) {
  return {
    documentRevisions: [
      {
        documentId: address.documentId,
        uri: address.uri,
        revision,
      } satisfies DocumentRevisionEvidence,
    ],
  };
}

export async function canonicalPath(call: ToolCall, path: string): Promise<string> {
  const { filePath } = splitDocumentFile(path);
  const parsed = parseToolAddress(filePath);
  const uri = parsed?.normalized ?? filePath;
  const slash = uri.lastIndexOf("/");
  const listing = await call.context.port.list(uri.slice(0, slash + 1));
  const folder = listing.ok ? listing.value.uri : null;
  return folder ? joinPath(folder, uri.slice(slash + 1)) : uri;
}
