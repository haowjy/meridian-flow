import {
  DOCUMENT_NOT_FOUND_MESSAGE,
  type DocumentCommandName,
  modelResult,
  removedFile,
} from "@meridian/agent-edit/integration";
import { formatAddress } from "@meridian/contracts/address";
import type { DocumentRemovalRecord } from "@meridian/contracts/protocol";
import type { ProjectId, ThreadId } from "@meridian/contracts/runtime";
import type { ThreadExecutionContext } from "@meridian/contracts/works";
import {
  type FileAccessDenied,
  type FileDestination,
  type FileEditRefusedError,
  type FileGrant,
  type FileNeed,
  type FileTarget,
  isFileAccessDenied,
  type Principal,
  runWithEditGrants,
} from "../../domains/file-policy/index.js";
import { documentTarget, threadContainerTarget } from "../file-targets.js";
import type {
  ResolvedDocumentAddress,
  ResolvedModelContextPort,
  ToolWiringDeps,
  WriteToolErrorOutput,
} from "./tool-context.js";

export async function agentPrincipal(
  deps: Pick<ToolWiringDeps, "readAgentChain">,
  context: ResolvedModelContextPort,
  execution: ThreadExecutionContext,
): Promise<Principal> {
  const { thread, primaryWork } = context.resolution;
  return {
    accountId: thread.userId as Principal["accountId"],
    agent: {
      projectId: thread.projectId as ProjectId,
      chain: await deps.readAgentChain(thread.id as ThreadId),
      writeTarget: execution.draftId
        ? {
            draftId: execution.draftId,
            handle: execution.scope.workHandle,
          }
        : null,
      askDraft: primaryWork?.draftId
        ? {
            draftId: primaryWork.draftId,
            handle: execution.scope.workHandle,
          }
        : null,
      askWork:
        primaryWork && !primaryWork.isNoWork
          ? { workId: primaryWork.id, handle: execution.scope.workHandle }
          : null,
    },
  };
}

export async function keptDraft(
  deps: Pick<ToolWiringDeps, "drafts">,
  grant: Pick<FileGrant, "facts">,
  documentId: string,
  execution: ThreadExecutionContext,
): Promise<FileDestination | null> {
  if (grant.facts.mount.mode !== "draftable" || !execution.draftId) return null;
  const draft = execution.draftId;
  const drafts = await deps.drafts.draftReview.list({ draft });
  return drafts.some((row) => row.documentId === documentId)
    ? { kind: "draft", draftId: draft, ownerHandle: execution.scope.workHandle }
    : null;
}

export async function documentGrant<N extends FileNeed>(
  deps: Pick<ToolWiringDeps, "fileAccess" | "documentRemovals">,
  principal: Principal,
  command: DocumentCommandName,
  address: Pick<ResolvedDocumentAddress, "documentId" | "filePath">,
  need: N,
  at?: FileDestination,
): Promise<FileGrant<N> | WriteToolErrorOutput> {
  const target = documentTarget(
    address.documentId,
    principal.agent && {
      spaceId: principal.agent.projectId,
      uri: address.filePath,
    },
  );
  const grant = at
    ? await deps.fileAccess.authorizeAt(principal, target, at, need)
    : await deps.fileAccess.authorize(principal, target, need);
  return isFileAccessDenied(grant)
    ? fileAccessDeniedError(
        command,
        grant,
        address.filePath,
        await removalBehind(deps, principal, grant),
      )
    : grant;
}

export async function removalBehind(
  deps: Pick<ToolWiringDeps, "fileAccess" | "documentRemovals">,
  principal: Principal,
  denial: FileAccessDenied,
): Promise<DocumentRemovalRecord | undefined> {
  if (denial.reason !== "not_found" || denial.target.kind !== "document") return undefined;
  const { documentId } = denial.target;
  if ((await deps.fileAccess.historyAccess(principal, documentId)) !== "deleted") return undefined;
  return (await deps.documentRemovals.lookup([documentId])).get(documentId);
}

export function removedFileResult(
  command: DocumentCommandName,
  removal: DocumentRemovalRecord,
  path?: string,
): WriteToolErrorOutput {
  const { status, message } = removedFile(removal);
  return {
    isError: true,
    output: modelResult({ command, status, payload: { ...(path ? { path } : {}), message } }),
  };
}

export function documentNotFoundError(
  command: DocumentCommandName,
  path?: string,
): WriteToolErrorOutput {
  const message = DOCUMENT_NOT_FOUND_MESSAGE;
  return {
    isError: true,
    output: modelResult({
      command,
      status: "document_not_found",
      payload: { ...(path ? { path } : {}), message },
    }),
  };
}

function fileAccessMessage({ reason }: FileAccessDenied): string {
  if (reason === "uploads_read_only") {
    const uploads = formatAddress({ mount: { kind: "uploads" }, path: "" });
    return `Files in ${uploads} are read-only. Read the file or copy it to an editable folder.`;
  }
  if (reason === "mount_read_only")
    return "This mount is read-only. Copy files to an editable folder to change them.";
  if (reason === "agent_read_only") {
    return "You can read files, but you can't edit them with read permission.";
  }
  return "You can't make that change here. Use ls to find an editable path.";
}

export function fileAccessDeniedError(
  command: DocumentCommandName,
  denial: FileAccessDenied,
  path?: string,
  removal?: DocumentRemovalRecord,
): WriteToolErrorOutput {
  if (denial.reason === "not_found")
    return removal
      ? removedFileResult(command, removal, path)
      : documentNotFoundError(command, path);
  const at = path ? { path } : {};
  return {
    isError: true,
    output: modelResult({
      command,
      status: "permission_denied",
      payload: {
        ...at,
        reason: denial.reason,
        message: fileAccessMessage(denial),
      },
    }),
  };
}

export function firstRefusal(refusal: FileEditRefusedError): FileAccessDenied {
  const [denial] = refusal.refused;
  if (!denial) throw new Error("A refused edit names at least one grant");
  return denial;
}

export async function inContainer<T>(
  deps: Pick<ToolWiringDeps, "fileAccess">,
  principal: Principal,
  command: DocumentCommandName,
  target: FileTarget | null,
  operation: () => Promise<T>,
): Promise<T | WriteToolErrorOutput> {
  if (!target) return operation();
  const grant = await deps.fileAccess.authorize(principal, target, "edit");
  if (isFileAccessDenied(grant)) return fileAccessDeniedError(command, grant);
  const result = await runWithEditGrants(deps.fileAccess, [grant], operation);
  if (result.ok) return result.value;
  return fileAccessDeniedError(command, firstRefusal(result.refusal));
}

export async function containerReadonly(
  deps: Pick<ToolWiringDeps, "fileAccess" | "works">,
  principal: Principal,
  context: ResolvedModelContextPort,
  path: string,
  at?: FileDestination,
): Promise<boolean | undefined> {
  const target = await threadContainerTarget(context.resolution, path);
  if (!target) return undefined;
  const destination: FileDestination =
    at ??
    (principal.agent?.writeTarget
      ? {
          kind: "draft",
          draftId: principal.agent.writeTarget.draftId,
          ownerHandle: principal.agent.writeTarget.handle,
        }
      : { kind: "live" });
  const grant = await deps.fileAccess.authorizeAt(principal, target, destination, "edit");
  return isFileAccessDenied(grant);
}

export function liveListing(version: "draft" | "live" | undefined): FileDestination | undefined {
  return version === "live" ? { kind: "live" } : undefined;
}
