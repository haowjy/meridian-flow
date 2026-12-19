import { randomUUID } from "node:crypto";
import type {
  AgentEditResultV1,
  DocumentCommandName,
  DocumentToolCommand,
  FrontierLookup,
  NamespaceCommandName,
  ReadToolInput,
  WriteCommand,
  WriteContext,
  WriteOutcome,
} from "@meridian/agent-edit/integration";
import {
  DOCUMENT_NOT_FOUND_MESSAGE,
  EDIT_FAILED_MESSAGE,
  formatDocumentFile,
  isDocumentNotFoundError,
  modelResult,
  returnedWriteResult,
  splitDocumentFile,
  survivingDraftNotice,
} from "@meridian/agent-edit/integration";
import type { DocumentId, ScratchOwnerId, ThreadId, TurnId } from "@meridian/contracts";
import { isReservedCommentPath, parseToolAddress } from "@meridian/contracts/address";
import type { ClosedOwnerWhy, ReturnedWhy } from "@meridian/contracts/commands";
import type {
  DocumentFileType,
  DocumentRemovalRecord,
  FileArrival,
} from "@meridian/contracts/protocol";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { ModelInfo } from "@meridian-flow/runtime/gateway";
import { ModelEditRefusal } from "../../domains/collab/index.js";
import {
  type FileAccessDenied,
  type FileDestination,
  FileEditRefusedError,
  type FileGrant,
  isFileAccessDenied,
  type Principal,
  runWithEditGrants,
} from "../../domains/file-policy/index.js";
import {
  isSkillsUri,
  type ModelEditHandlerResult,
  type ResultEvidence,
  readSkill,
  refuseSkillWrite,
  type ToolHandlerContext,
} from "../../domains/runtime/index.js";
import { createObjectStorageUrl } from "../../domains/storage/index.js";
import { scratchOwnerFor } from "../../domains/tree/index.js";
import type { OwnerFate } from "../../shared/chat-drafts.js";
import { documentTarget, threadContainerTarget } from "../file-targets.js";
import { type ReadPlacement, readBinaryFile } from "./binary-read.js";
import { readCopySource } from "./copy-source.js";
import {
  documentGrant,
  documentNotFoundError,
  fileAccessDeniedError,
  firstRefusal,
  inContainer,
  keptDraft,
  removalBehind,
  removedFileResult,
} from "./file-access.js";
import { readDocument } from "./read-document.js";
import { evidenceOf, threadShownLinks } from "./shown-link-capture.js";
import {
  areaOfPath,
  namesEvidence,
  printedNames,
  type Reached,
  reachShown,
} from "./shown-paths.js";
import {
  contextErrorMessage,
  documentRevisionMetadata,
  isToolError,
  operationFailed,
  type ResolvedDocumentAddress,
  type ResolvedModelContextPort,
  resolveToolCall,
  type ToolCall,
  type ToolWiringDeps,
  type WriteToolErrorOutput,
  writeToolError,
} from "./tool-context.js";
import { runTreeToolCommand } from "./tree-commands.js";
import { runTreeInverse } from "./tree-inverse.js";

export const RESERVED_COMMENT_PATH_MESSAGE =
  "Comments are reached with the comment tool, not file tools.";

type EngineWriteInput = Exclude<DocumentToolCommand, { command: NamespaceCommandName }>;

export async function resolveDocumentAddress(
  context: ResolvedModelContextPort,
  command: DocumentCommandName,
  path: string,
  options: {
    origin?: import("../../domains/context/index.js").WriteProvenance;
    recordCreate?: NonNullable<
      import("../../domains/context/ports/context-adapter.js").ContextEnsureTrackedPortOptions["recordCreate"]
    >;
    into?: string;
    arrival?: FileArrival;
    mergeSameKind?: boolean;
    /** A program's address: stored names only (`report` never reaches a chapter `report.md`). */
    exact?: boolean;
  } = {},
): Promise<ResolvedDocumentAddress | WriteToolErrorOutput> {
  const port = context.port;
  const { filePath: basePath, fragment } = splitDocumentFile(path);
  if (isReservedCommentPath(basePath)) {
    return writeToolError(command, RESERVED_COMMENT_PATH_MESSAGE, "invalid_write", { path });
  }
  if (command === "create") {
    if (fragment) return writeToolError(command, `${command} does not accept a #fragment in path`);
    const ensureOptions = {
      ...(options.origin ? { origin: options.origin } : {}),
      ...(options.recordCreate ? { recordCreate: options.recordCreate } : {}),
      ...(options.into ? { into: options.into } : {}),
      ...(options.arrival ? { arrival: options.arrival } : {}),
      ...(options.mergeSameKind ? { mergeSameKind: true } : {}),
    };
    const ensured = await port.ensureTrackedDocument(
      basePath,
      Object.keys(ensureOptions).length > 0 ? ensureOptions : undefined,
    );
    if (!ensured.ok) {
      return writeToolError(command, contextErrorMessage(command, ensured.error));
    }
    return {
      documentId: ensured.value.documentId,
      uri: ensured.value.uri,
      filePath: ensured.value.uri,
      created: ensured.value.created,
    };
  }

  const ref = await port.stat(basePath, options.exact ? { exact: true } : undefined);
  if (!ref.ok) {
    if (ref.error.code === "not_found") {
      return writeToolError(
        command,
        ref.error.message ?? DOCUMENT_NOT_FOUND_MESSAGE,
        "document_not_found",
        {
          path: path,
        },
      );
    }
    const unknownAddress =
      ref.error.code === "invalid_uri" &&
      (command === "read" || ref.error.unknownScheme !== undefined);
    return writeToolError(
      command,
      contextErrorMessage(command, ref.error),
      unknownAddress ? "document_not_found" : "invalid_write",
      unknownAddress ? { path: path } : {},
    );
  }
  if (isReservedCommentPath(ref.value.uri)) {
    return writeToolError(command, RESERVED_COMMENT_PATH_MESSAGE, "invalid_write", {
      path: ref.value.uri,
    });
  }
  if (ref.value.kind !== "tracked") {
    return writeToolError(command, operationFailed(command, "binary_file"), "binary_file", {
      path: ref.value.uri,
    });
  }
  if (!ref.value.documentId) {
    return writeToolError(command, operationFailed(command, "document_id_missing"));
  }
  return {
    documentId: ref.value.documentId,
    uri: ref.value.uri,
    filePath: ref.value.uri,
    ...(fragment === undefined ? {} : { fragment }),
  };
}

function buildAgentWriteCommand(
  input: EngineWriteInput,
  address: ResolvedDocumentAddress,
  toolUseId: string | undefined,
): WriteCommand {
  return {
    ...input,
    documentId: address.documentId,
    path: formatDocumentFile(address),
    tool_use_id: toolUseId,
  };
}

function withDestination(
  outcome: WriteOutcome,
  destination: FileDestination,
  command: EngineWriteInput["command"],
): WriteOutcome {
  if (outcome.isError) return outcome;
  if (command === "undo" || command === "revert") return outcome;
  return {
    ...outcome,
    result: {
      ...outcome.result,
      destination: destination.kind,
      ...(destination.kind === "draft" ? { draftWork: destination.ownerHandle ?? "/" } : {}),
    },
  };
}

const isTextEdit = (command: string) => command === "edit";
const isInverseCommand = (command: string) => command === "undo" || command === "revert";
const settlesOnRemoval = (command: string) => isTextEdit(command) || isInverseCommand(command);

async function deniedWrite(
  deps: ToolWiringDeps,
  principal: Principal,
  parsed: EngineWriteInput,
  address: ResolvedDocumentAddress,
  ctx: ToolHandlerContext,
  denial: FileAccessDenied,
) {
  const removal = await removalBehind(deps, principal, denial);
  return removal
    ? returnedEdit(parsed, address, ctx, { removal })
    : fileAccessDeniedError(parsed.command, denial, address.filePath);
}

async function returnedEdit(
  parsed: Pick<EngineWriteInput, "command">,
  address: Pick<ResolvedDocumentAddress, "filePath">,
  ctx: ToolHandlerContext,
  detail: { removal?: DocumentRemovalRecord },
): Promise<WriteOutcome & { isError: false; evidence: ResultEvidence }> {
  const returned = returnedWriteResult("document_removed", { ...detail, thisChat: ctx.threadId });
  return {
    status: "returned",
    isError: false,
    revision: null,
    command: parsed.command,
    result: modelResult({
      command: parsed.command,
      status: "returned",
      payload: {
        path: address.filePath,
        ...returned.model,
      },
    }),
    evidence: { shown: [] },
  };
}

async function removedAnswer(
  deps: ToolWiringDeps,
  written: Parameters<typeof returnedEdit>[0],
  ctx: ToolHandlerContext,
  reached: Reached,
): Promise<{
  output: Awaited<ReturnType<typeof returnedEdit>>["result"];
  evidence: ResultEvidence;
} | null> {
  if (reached.node?.kind !== "document") return null;
  const id = reached.node.id as DocumentId;
  const removal = (await deps.documentRemovals.lookup([id])).get(id);
  if (!removal) return null;
  const outcome = await returnedEdit(written, { filePath: reached.path }, ctx, { removal });
  return { output: outcome.result, evidence: outcome.evidence };
}

async function writeUnderGrant(
  deps: ToolWiringDeps,
  call: ToolCall,
  parsed: EngineWriteInput,
  address: ResolvedDocumentAddress,
  editCopies: WriteContext["editCopies"],
  ctx: ToolHandlerContext,
  uploadsChat: string | null | undefined,
  given?: FileGrant<"edit">,
): Promise<
  | (WriteOutcome & { isError: false; evidence: ResultEvidence })
  | (WriteToolErrorOutput & { evidence?: ResultEvidence })
> {
  const { principal } = call;
  let grant = given;
  if (!grant) {
    const target = documentTarget(
      address.documentId,
      principal.agent && {
        spaceId: principal.agent.projectId,
        uri: address.filePath,
      },
    );
    const authorized = await deps.fileAccess.authorize(principal, target, "edit");
    if (isFileAccessDenied(authorized))
      return deniedWrite(deps, principal, parsed, address, ctx, authorized);
    grant = authorized;
  }
  let written: WriteOutcome;
  try {
    written = await deps.documentSync
      .modelEdits()
      .write(buildAgentWriteCommand(parsed, address, ctx.toolCallId), {
        threadId: ctx.threadId,
        turnId: ctx.turnId,
        responseIdentity: ctx.responseIdentity,
        tool_use_id: ctx.toolCallId,
        ...(uploadsChat ? { uploadsChat } : {}),
        grant,
        shownLinks: threadShownLinks(deps, ctx.threadId),
        ...(ctx.frontiers ? { frontiers: ctx.frontiers } : {}),
        editCopies,
      });
  } catch (cause) {
    if (isDocumentNotFoundError(cause)) {
      if (cause.removal && settlesOnRemoval(parsed.command))
        return returnedEdit(parsed, address, ctx, {
          removal: cause.removal,
        });
      return cause.removal
        ? removedFileResult(parsed.command, cause.removal, address.filePath)
        : documentNotFoundError(parsed.command, address.filePath);
    }
    if (!(cause instanceof FileEditRefusedError)) throw cause;
    return deniedWrite(deps, principal, parsed, address, ctx, firstRefusal(cause));
  }
  if (written.result.status === "returned" && written.result.returned?.why === "document_removed") {
    const removal = (await deps.documentRemovals.lookup([address.documentId])).get(
      address.documentId,
    );
    return returnedEdit(parsed, address, ctx, {
      ...(removal ? { removal } : {}),
    });
  }
  const evidence = evidenceOf(address.documentId, written);
  if (written.isError)
    return {
      isError: true,
      output: written.result,
      evidence,
    };
  const { showing: _showing, frontier: _frontier, ...outcome } = written;
  return {
    ...withDestination(outcome, grant.destination, parsed.command),
    evidence,
  } as WriteOutcome & {
    isError: false;
    evidence: ResultEvidence;
  };
}

async function printedOf(
  call: ToolCall,
  address: ResolvedDocumentAddress,
  reached: Pick<Reached, "delta" | "node"> | null,
  version?: "draft" | "live",
) {
  if (reached?.node?.id === address.documentId && reached.delta) return reached.delta;
  const area = areaOfPath(address.uri)?.area;
  return area ? printedNames(call, area, [address.documentId], version) : reached?.delta;
}

export async function readTrackedDocument(
  deps: ToolWiringDeps,
  input: ReadToolInput,
  ctx: Pick<ToolHandlerContext, "threadId" | "turnId" | "responseIdentity" | "toolCallId"> &
    Partial<Pick<ToolHandlerContext, "frontiers" | "shownNames" | "workBinding">>,
  options: {
    expectedDocumentId?: string;
    recordingFrontier?: FrontierLookup;
    model?: () => Promise<ModelInfo | undefined>;
    placement?: ReadPlacement;
  } = {},
): Promise<{
  output: AgentEditResultV1;
  revision: string | null;
  isError?: true;
  metadata?: ReturnType<typeof documentRevisionMetadata>;
  evidence?: ResultEvidence;
}> {
  const { path, format, version, ...selection } = input;
  const call = await resolveToolCall(deps, "read", ctx, version);
  if (isToolError(call)) return { ...writeToolError("read", call.output.message), revision: null };
  const reached = await reachShown(deps, call, ctx, path, {
    ...(version ? { version } : {}),
  });
  if (reached.gone)
    return {
      ...writeToolError("read", reached.gone, "document_not_found", { path }),
      revision: null,
    };
  if (isReservedCommentPath(reached.path)) {
    return {
      ...writeToolError("read", RESERVED_COMMENT_PATH_MESSAGE, "invalid_write", { path }),
      revision: null,
    };
  }
  if (reached.node?.kind === "folder") {
    const { entries } = reached.node;
    const message = `${reached.path} is a folder with ${entries} ${entries === 1 ? "entry" : "entries"}.`;
    return { ...writeToolError("read", message, "document_not_found", { path }), revision: null };
  }
  const address = await resolveDocumentAddress(call.context, "read", reached.path);
  if (isToolError(address)) {
    if (address.output.status === "binary_file")
      return readBinaryFile(
        deps,
        call,
        { ...input, path: reached.path },
        await options.model?.(),
        options.placement ?? "tool-result",
      );
    return { ...address, revision: null };
  }
  if (options.expectedDocumentId !== undefined && address.documentId !== options.expectedDocumentId)
    return {
      ...writeToolError(
        "read",
        operationFailed("read", "reference_unavailable"),
        "document_not_found",
      ),
      revision: null,
    };
  const decided = await documentGrant(deps, call.principal, "read", address, "read");
  if (isToolError(decided)) return { ...decided, revision: null };
  const kept =
    version === "draft" ? await keptDraft(deps, decided, address.documentId, call.execution) : null;
  const grant = kept
    ? await documentGrant(deps, call.principal, "read", address, "read", kept)
    : decided;
  if (isToolError(grant)) return { ...grant, revision: null };
  const outcome = await readDocument(
    deps,
    grant,
    address,
    {
      selection,
      format,
      ...(version ? { version } : {}),
      ...(options.recordingFrontier ? { recordingFrontier: options.recordingFrontier } : {}),
      ...(ctx.frontiers ? { planningFrontier: ctx.frontiers.planning } : {}),
    },
    ctx,
  );
  if (outcome.isError) {
    return {
      isError: true,
      output: outcome.result,
      revision: outcome.revision,
    };
  }
  const owner = await deps.contextPorts.chatFiles.notice(
    call.context.resolution.thread.projectId,
    path,
  );
  const at = parseToolAddress(address.uri);
  const parsedUri = at && sourcePathOf(at);
  const surviving =
    parsedUri && grant.destination.kind === "draft" && grant.facts.deleted
      ? survivingDraftNotice(
          (await deps.documentRemovals.lookup([address.documentId])).get(address.documentId),
          parsedUri.scheme,
        )
      : null;
  const notice = [owner && "notice" in owner ? owner.notice : null, surviving]
    .filter(Boolean)
    .join("\n");
  return {
    output: {
      ...outcome.result,
      ...owner,
      ...(notice ? { notice } : {}),
    },
    revision: outcome.revision,
    metadata: documentRevisionMetadata(address, outcome.revision),
    evidence: {
      ...evidenceOf(address.documentId, outcome),
      ...namesEvidence(await printedOf(call, address, reached, version)),
    },
  };
}

export function createReadHandler(deps: ToolWiringDeps) {
  return async (input: unknown, ctx: ToolHandlerContext) => {
    const parsed = input as ReadToolInput;
    if (isSkillsUri(parsed.path)) return readSkill(deps, ctx.threadId, parsed);
    const { revision: _revision, ...result } = await readTrackedDocument(deps, parsed, ctx, {
      model: async () => ctx.model,
      ...(ctx.frontiers ? { recordingFrontier: ctx.frontiers.recording } : {}),
    });
    return result;
  };
}

export interface BinaryWriteCommand {
  address: string;
  bytes: Uint8Array;
  mimeType: string;
  fileType: DocumentFileType;
  documentId?: string;
  mergeSameKind?: boolean;
}

/**
 * Writes a stored file through the same `modelEdits` settlement, grant check, and tree-receipt
 * path as text writes, so binary writes share idempotency, closed-owner handling, and retry.
 */
export function createBinaryWriteHandler(deps: ToolWiringDeps) {
  return async (
    input: BinaryWriteCommand,
    call: ToolCall,
    ctx: ToolHandlerContext,
  ): Promise<ModelEditHandlerResult> => {
    const edit = ctx.modelEdit;
    if (!edit) throw new Error("A binary write is a document command: the executor keys it");
    let planned: OwnerFate = null;
    for (;;) {
      const settle = effectSettler(deps, ctx, edit, "create", planned);
      try {
        return await settle(async () => {
          const target = await threadContainerTarget(call.context.resolution, input.address);
          if (!target) return writeToolError("create", "file destination not found");
          const grant = await deps.fileAccess.authorize(call.principal, target, "edit");
          if (isFileAccessDenied(grant)) return writeToolError("create", grant.reason);
          const projectId = call.context.resolution.thread.projectId;
          const key = `sandbox/${projectId}/${randomUUID()}`;
          const put = await deps.objectStore.put(key, input.bytes, input.mimeType);
          if (!put.ok) return writeToolError("create", put.error.message);
          const storageUrl = createObjectStorageUrl(key);
          let editHandle: string | undefined;
          const admitted = await runWithEditGrants(deps.fileAccess, [grant], () =>
            call.context.port.writeBinary(input.address, {
              fileType: input.fileType,
              storageUrl,
              mimeType: input.mimeType,
              sizeBytes: input.bytes.byteLength,
              ...(input.documentId
                ? { documentId: input.documentId }
                : input.mergeSameKind
                  ? { mergeSameKind: true }
                  : {}),
              origin: {
                type: "agent",
                agentSlug: ctx.agentSlug,
                threadId: ctx.threadId,
                turnId: ctx.turnId,
              },
              recordWrite: async ({ op, documentId, record, folders, draftId, uri }) => {
                const receipt = await deps.documentSync.treeHistory().recordAgentTreeChange({
                  subject: documentId,
                  nodes: [
                    { nodeId: documentId, beforeAt: op === "create" ? null : uri, afterAt: uri },
                  ],
                  records: [...folders, { record, node: documentId }],
                  op,
                  threadId: ctx.threadId as ThreadId,
                  ...(ctx.turnId ? { turnId: ctx.turnId as TurnId } : {}),
                  ...(ctx.responseIdentity ? { responseIdentity: ctx.responseIdentity } : {}),
                  toolCallId: edit.key.toolCallId,
                  ...(draftId ? { draftId } : {}),
                  shownAt: uri,
                });
                editHandle = receipt.handle;
              },
            }),
          );
          if (!admitted.ok)
            return writeToolError("create", admitted.refusal.refused[0]?.reason ?? "not saved");
          const result = admitted.value;
          if (!result.ok) {
            return writeToolError(
              "create",
              ("message" in result.error && result.error.message) || result.error.code,
            );
          }
          const landedPath = result.value.uri || input.address;
          return {
            output: {
              status: "success",
              path: landedPath,
              ...(editHandle ? { write: { id: editHandle } } : {}),
              destination: result.value.placement,
            },
            metadata: {
              documentRevisions: [{ documentId: result.value.documentId }],
              storageUrl,
            },
          };
        }, parseToolAddress(input.address)?.mount.kind === "home");
      } catch (cause) {
        if (!(cause instanceof ModelWriteOwnerChanged)) throw cause;
        planned = cause.why;
      }
    }
  };
}

/** `arrival` is how new documents' content reached Flow: typed by the model, or written by a program (bash). */
export function createWriteHandler(deps: ToolWiringDeps, arrival: FileArrival = "typed") {
  const write = async (
    written: DocumentToolCommand,
    ctx: ToolHandlerContext,
    planned: OwnerFate,
    edit: NonNullable<ToolHandlerContext["modelEdit"]>,
  ) => {
    if (planned === "purged")
      return effectSettler(deps, ctx, edit, written.command, planned)(async () => ({}));
    let call = await resolveToolCall(deps, written.command, ctx);
    if (isToolError(call)) return writeToolError(written.command, call.output.message);
    if (
      (planned === "work_archived" || planned === "work_deleted") &&
      call.execution.draftId === null &&
      call.context.resolution.primaryWork &&
      !call.context.resolution.primaryWork.isNoWork &&
      deps.resolveOrCreateWorkDraft
    ) {
      const lazyDraftId = await deps.resolveOrCreateWorkDraft({
        workId: call.context.resolution.primaryWork.id,
        projectId: call.context.resolution.thread.projectId,
        userId: call.context.resolution.thread.userId,
      });
      if (lazyDraftId) {
        const retargeted = await resolveToolCall(
          deps,
          written.command,
          ctx,
          undefined,
          lazyDraftId,
        );
        if (isToolError(retargeted))
          return writeToolError(written.command, retargeted.output.message);
        call = retargeted;
      }
    }
    const scratch =
      parseToolAddress(written.path)?.mount.kind === "scratch"
        ? await threadContainerTarget(call.context.resolution, written.path)
        : null;
    const { thread, primaryWork } = call.context.resolution;
    const bound = primaryWork ? scratchOwnerFor(thread, primaryWork) : undefined;
    const destinationOwner: ScratchOwnerId | undefined =
      scratch?.kind !== "container"
        ? undefined
        : scratch.owner.scope === "work" &&
            (bound?.scope !== "work" || bound.workId !== scratch.owner.workId)
          ? { kind: "work", workId: scratch.owner.workId }
          : scratch.owner.scope === "lineage" &&
              (bound?.scope !== "lineage" || bound.rootThreadId !== scratch.owner.rootThreadId)
            ? {
                kind: "lineage",
                projectId: scratch.owner.projectId,
                rootThreadId: scratch.owner.rootThreadId,
              }
            : undefined;
    const settle = effectSettler(deps, ctx, edit, written.command, planned, destinationOwner);
    const exact = arrival === "program";
    if (
      written.command === "move" ||
      written.command === "delete" ||
      (written.command === "create" && written.path.endsWith("/"))
    )
      return runTreeToolCommand(deps, call, written, ctx, edit.key, settle, { exact });
    const { context, principal } = call;
    const isInverse = isInverseCommand(written.command);
    const creates = written.command === "create";
    let reached: Reached | undefined;
    let parsed = written;
    if (!isInverse) {
      const first = await reachShown(deps, call, ctx, written.path, {
        folderOf: creates,
        deleted: !creates,
        exact,
      });
      if (first.gone) return writeToolError(written.command, first.gone, "document_not_found");
      const removed = await removedAnswer(deps, written, ctx, first);
      if (removed) return settle(async () => removed);
      reached = first;
      parsed = { ...written, path: first.path } as typeof written;
    }
    const target = creates ? await threadContainerTarget(context.resolution, parsed.path) : null;

    let editCopies: WriteContext["editCopies"];
    if (parsed.command === "edit") {
      const copies = await Promise.all(
        parsed.edits.map(({ from }) => (from ? readCopySource(deps, call, from, ctx) : undefined)),
      );
      const nodes = new Map<number, NonNullable<WriteOutcome["nodes"]>>();
      const edits = [...parsed.edits];
      for (const [index, source] of copies.entries()) {
        if (!source) continue;
        if (isToolError(source)) return source;
        const item = edits[index];
        if (item?.from) edits[index] = { ...item, from: { ...item.from, path: source.path } };
        nodes.set(index, source.nodes);
      }
      parsed = { ...parsed, edits };
      if (nodes.size) editCopies = nodes;
    }

    let existing: ResolvedDocumentAddress | undefined;
    if (!isInverse && !creates) {
      const found = await resolveDocumentAddress(context, parsed.command, parsed.path, { exact });
      if (isToolError(found)) return found;
      existing = found;
    }

    let refresh: DocumentId | undefined;
    const effect = async () => {
      refresh = undefined;
      let treeUndone: string[] = [];
      let engine = parsed;
      if (isInverse) {
        const tree = await runTreeInverse(
          deps,
          call,
          written as Parameters<typeof runTreeInverse>[2],
          ctx,
        );
        if (tree?.kind === "answer") return tree.answer;
        if (tree?.kind === "then_text") {
          treeUndone = tree.undone;
          engine = { ...written, count: tree.count } as typeof written;
        }
        const first = await reachShown(deps, call, ctx, written.path, { deleted: true, exact });
        if (tree?.kind === "then_text" && !first.node) return tree.answer;
        if (first.gone) return writeToolError(written.command, first.gone, "document_not_found");
        const removed = await removedAnswer(deps, written, ctx, first);
        if (removed) return tree?.kind === "then_text" ? tree.answer : removed;
        reached = first;
        engine = { ...engine, path: first.path } as typeof written;
      }
      const resolveCreated = () =>
        inContainer(deps, principal, engine.command, target, () =>
          resolveDocumentAddress(context, engine.command, engine.path, {
            origin: {
              type: "agent",
              agentSlug: ctx.agentSlug,
              threadId: ctx.threadId,
              turnId: ctx.turnId,
            },
            ...(creates && reached?.node?.kind === "folder" ? { into: reached.node.id } : {}),
            arrival,
            ...(exact ? { mergeSameKind: true, exact: true } : {}),
            ...(creates
              ? {
                  recordCreate: async ({ documentId, record, folders, draftId, uri }) => {
                    await deps.documentSync.treeHistory().recordAgentTreeChange({
                      subject: documentId,
                      nodes: [{ nodeId: documentId, beforeAt: null, afterAt: uri }],
                      records: [...folders, { record, node: documentId }],
                      threadId: ctx.threadId as ThreadId,
                      ...(ctx.turnId
                        ? { turnId: ctx.turnId as import("@meridian/contracts").TurnId }
                        : {}),
                      ...(ctx.responseIdentity ? { responseIdentity: ctx.responseIdentity } : {}),
                      ...(ctx.toolCallId ? { toolCallId: ctx.toolCallId } : {}),
                      op: "create",
                      ...(draftId ? { draftId } : {}),
                      shownAt: uri,
                    });
                  },
                }
              : {}),
          }),
        );
      const address = existing ?? (await resolveCreated());
      if (isToolError(address)) return address;

      let outcome = await writeUnderGrant(
        deps,
        call,
        engine,
        address,
        editCopies,
        ctx,
        context.resolution.uploadsOwner?.chatRef,
      );
      if (isInverse && !outcome.isError && outcome.result.status === "success") {
        const located = await call.context.port.locate(address.documentId);
        const now = located.ok ? (located.value?.uri ?? null) : null;
        if (now && now !== outcome.result.path)
          outcome = { ...outcome, result: { ...outcome.result, path: now } };
        else if (!now && outcome.result.documentEmpty)
          outcome = { ...outcome, result: { ...outcome.result, documentEmpty: false } };
      }
      if (outcome.isError)
        return { isError: true, output: outcome.output, evidence: outcome.evidence };
      if (creates && address.created && outcome.result.status === "success")
        outcome = {
          ...outcome,
          result: { ...outcome.result, created: true },
        };
      if (creates && reached?.kept)
        outcome = {
          ...outcome,
          result: {
            ...outcome.result,
            message: [`kept: ${reached.kept}`, outcome.result.message].filter(Boolean).join("\n"),
          },
        };
      if (treeUndone.length > 0)
        outcome = {
          ...outcome,
          result: {
            ...outcome.result,
            message: [`undone: ${treeUndone.join(", ")}`, outcome.result.message]
              .filter(Boolean)
              .join("\n"),
          },
        };

      if (outcome.result.unchanged !== true && outcome.result.status !== "returned")
        refresh = address.documentId as DocumentId;
      const notice = await deps.contextPorts.chatFiles.notice(
        context.resolution.thread.projectId,
        engine.path,
      );
      return {
        output: notice ? { ...outcome.result, ...notice } : outcome.result,
        metadata: documentRevisionMetadata(address, outcome.revision),
        evidence: {
          ...outcome.evidence,
          ...namesEvidence(
            await printedOf(call, address, creates || isInverse ? null : (reached ?? null)),
          ),
        },
      };
    };
    const result = await settle(
      effect,
      parseToolAddress(existing?.uri ?? parsed.path)?.mount.kind === "home",
    );
    if (refresh && !(isCommandResult(result) && result.modelEdit.status !== "done"))
      await deps.documentSync.refreshDocumentProjection({
        documentId: refresh,
        threadId: ctx.threadId,
      });
    return result;
  };
  return async (written: DocumentToolCommand, ctx: ToolHandlerContext) => {
    const edit = ctx.modelEdit;
    if (!edit) throw new Error("A write is a document command: the executor keys it");
    const skillRefusal = refuseSkillWrite(written);
    if (skillRefusal) return skillRefusal;
    let planned: OwnerFate = null;
    for (;;) {
      const settle = effectSettler(deps, ctx, edit, written.command, planned);
      try {
        const answer = await write(written, ctx, planned, edit);
        const result = isToolError(answer) ? await settle(async () => answer) : answer;
        if (
          written.command === "edit" &&
          isCommandResult(result) &&
          result.modelEdit.status !== "never"
        ) {
          const status = (result.modelEdit.result.toolResult.result as Partial<AgentEditResultV1>)
            ?.status;
          if (status === "not_found") ctx.reportWrongCall?.("edit_not_found");
          if (status === "ambiguous_match") ctx.reportWrongCall?.("edit_ambiguous");
        }
        return result;
      } catch (cause) {
        if (!(cause instanceof ModelWriteOwnerChanged)) throw cause;
        planned = cause.why;
      }
    }
  };
}

class TransientEditFailure extends Error {}

class ModelWriteOwnerChanged extends Error {
  constructor(readonly why: OwnerFate) {
    super("The model write owner changed before the command began");
  }
}

function effectSettler(
  deps: ToolWiringDeps,
  ctx: ToolHandlerContext,
  edit: NonNullable<ToolHandlerContext["modelEdit"]>,
  command: DocumentToolCommand["command"],
  planned: OwnerFate,
  destinationOwner?: ScratchOwnerId,
): (
  effect: () => Promise<unknown>,
  writesAccountFiles?: boolean,
) => Promise<ModelEditHandlerResult> {
  // What a command's effect leaves in memory outlives its rollback. The reply's own updates are
  // the one such state an effect writes; each attempt, including the command transaction's own
  // rerun after a deadlock, starts from what the reply held before it, and a rolled-back or
  // refused one returns to it.
  const run = async (
    effect: () => Promise<unknown>,
    retried: boolean,
    writesAccountFiles: boolean | undefined,
  ) => {
    const restore = ctx.frontiers?.reply?.checkpoint();
    const settled = await attempt(effect, retried, restore, writesAccountFiles).catch((cause) => {
      restore?.();
      throw cause;
    });
    if (settled.outcome.status === "refused") restore?.();
    return settled;
  };
  const attempt = (
    effect: () => Promise<unknown>,
    retried: boolean,
    restore: (() => void) | undefined,
    writesAccountFiles: boolean | undefined,
  ) =>
    deps.documentSync.modelEdits().run({
      key: edit.key,
      owner: { threadId: ctx.threadId, turnId: ctx.turnId },
      signal: ctx.signal,
      writesAccountFiles,
      async effect(why) {
        restore?.();
        if (why !== planned) throw new ModelWriteOwnerChanged(why);
        const destination =
          why !== "purged" && destinationOwner
            ? await deps.documentSync.modelEdits().writeOwner(edit.key, destinationOwner)
            : why;
        const raw =
          why === "purged" || destination === "purged"
            ? {
                output: modelResult({
                  command,
                  status: "returned",
                  payload: returnedWriteResult("purged").model,
                }),
              }
            : markKeptWrite(await effect(), destination);
        if (!retried && isServerFailure(raw)) throw new TransientEditFailure();
        const rendered = edit.render(raw);
        if (isErrorOutput(raw)) throw new ModelEditRefusal(rendered.toolResult, rendered.evidence);
        const returned = returnedOf(raw);
        return returned
          ? {
              ...rendered,
              settled: [
                {
                  rule: "returned",
                  why: returned.why,
                  ...(returned.kept ? { kept: true as const } : {}),
                },
              ],
            }
          : rendered;
      },
    });
  const failed = () =>
    deps.documentSync.modelEdits().run({
      key: edit.key,
      owner: { threadId: ctx.threadId, turnId: ctx.turnId },
      signal: ctx.signal,
      async effect() {
        const rendered = edit.render(
          writeToolError(command, EDIT_FAILED_MESSAGE, "internal_error"),
        );
        throw new ModelEditRefusal(rendered.toolResult, rendered.evidence);
      },
    });
  return async (effect, writesAccountFiles): Promise<ModelEditHandlerResult> => {
    const { outcome, evidence } = await run(effect, false, writesAccountFiles)
      .catch((cause) => {
        if (ctx.signal.aborted || cause instanceof ModelWriteOwnerChanged) throw cause;
        return run(effect, true, writesAccountFiles);
      })
      .catch((cause) => {
        if (ctx.signal.aborted || cause instanceof ModelWriteOwnerChanged) throw cause;
        return failed();
      });
    return { modelEdit: outcome, ...(evidence ? { evidence } : {}) };
  };
}

function markKeptWrite(value: unknown, why: ClosedOwnerWhy | null): unknown {
  if (!why || isErrorOutput(value) || returnedOf(value)) return value;
  const answer = value as { output?: AgentEditResultV1 };
  if (!answer.output || answer.output.unchanged === true) return value;
  const isScratch = parseToolAddress(answer.output.path ?? "")?.mount.kind === "scratch";
  if (why === "draft_deleted" && isScratch) return value;
  const { message, returned } =
    returnedWriteResult(why, {
      scratch: isScratch,
      review: answer.output.destination === "draft",
    }).model ?? {};
  return {
    ...answer,
    output: {
      ...answer.output,
      status: "returned",
      message: [answer.output.message, message].filter(Boolean).join("\n"),
      returned,
    },
  };
}

function isServerFailure(value: unknown): boolean {
  if (!isErrorOutput(value)) return false;
  const status = (value as { output?: { status?: unknown } }).output?.status;
  return status === "internal_error" || status === "partial_failure";
}

function returnedOf(value: unknown): { why: ReturnedWhy; kept?: true } | null {
  const output = (
    value as { output?: { status?: unknown; returned?: { why: ReturnedWhy; kept?: true } } }
  )?.output;
  return output?.status === "returned" ? (output.returned ?? null) : null;
}

function isErrorOutput(value: unknown): boolean {
  return (
    typeof value === "object" && value !== null && (value as { isError?: unknown }).isError === true
  );
}

function isCommandResult(value: unknown): value is ModelEditHandlerResult {
  return typeof value === "object" && value !== null && "modelEdit" in value;
}
