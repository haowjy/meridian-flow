import type {
  DocumentVersion,
  WriteOutcome,
  WriteToolInput,
} from "@meridian/agent-edit/integration";
import {
  DOCUMENT_NOT_FOUND_MESSAGE,
  modelResult,
  splitDocumentFile,
} from "@meridian/agent-edit/integration";
import { copyBinaryDocument } from "../../domains/context/binary-copy.js";
import { contextPortForThread } from "../../domains/context/context-port-resolution.js";
import type { BinaryFileRef, FileRef } from "../../domains/context/ports/context-port.js";
import type { FileGrant, Principal } from "../../domains/file-policy/index.js";
import type { ToolHandlerContext } from "../../domains/runtime/index.js";
import type { CopiedFrom, DocumentCreationMetadata } from "../../domains/tree/document-metadata.js";
import { documentGrant } from "./file-access.js";
import { type ReadSelection, readDocument } from "./read-document.js";
import { goneMessage, refusalMessage } from "./refusal-copy.js";
import { reachShown } from "./shown-paths.js";
import {
  isToolError,
  type ResolvedDocumentAddress,
  type ResolvedModelContextPort,
  type ToolCall,
  type ToolWiringDeps,
  type WriteToolErrorOutput,
  writeToolError,
} from "./tool-context.js";

type CopySource = { path: string; in?: ReadSelection["in"]; version?: DocumentVersion };

export interface CopiedSource {
  nodes: NonNullable<WriteOutcome["nodes"]>;
  sourceDocumentId: string;
  wholeDocument: boolean;
  aheadSettlements: ReadonlyMap<string, string>;
  copiedFrom: CopiedFrom;
  inherited?: Pick<DocumentCreationMetadata, "properties" | "aliases">;
}

export async function readCopySource(
  deps: ToolWiringDeps,
  call: ToolCall,
  command: "insert" | "replace" | "copy",
  source: CopySource,
  ctx: Pick<ToolHandlerContext, "threadId" | "turnId" | "responseIdentity">,
): Promise<CopiedSource | WriteToolErrorOutput> {
  const resolved = await resolveCopySource(deps, call, command, source, ctx);
  if (isToolError(resolved)) return resolved;
  if (resolved.ref.kind !== "tracked") {
    return writeToolError(
      command,
      fromMessage(source, refusalMessage({ kind: "binary_blocks" })),
      "binary_file",
    );
  }
  return readTrackedCopySource(deps, call.principal, command, source, resolved.address, ctx);
}

export async function resolveCopySource(
  deps: ToolWiringDeps,
  call: ToolCall,
  command: "insert" | "replace" | "copy",
  source: CopySource,
  ctx: Pick<ToolHandlerContext, "threadId" | "responseIdentity" | "shownNames">,
): Promise<{ ref: FileRef; address: ResolvedDocumentAddress } | WriteToolErrorOutput> {
  const { resolution } = call.context;
  const versioned = source.version
    ? {
        ...call,
        context: {
          resolution,
          port: contextPortForThread(deps.contextPorts, resolution, {
            version: source.version,
            writeMode: call.execution.aiWriteMode,
          }),
        },
      }
    : call;
  const reached = await reachShown(deps, versioned, ctx, source.path, {
    ...(source.version ? { version: source.version } : {}),
  });
  if (reached.gone)
    return writeToolError(
      command,
      fromMessage(source, goneMessage(source.path, reached.gone)),
      "document_not_found",
    );
  const { filePath: basePath, fragment } = splitDocumentFile(reached.path);
  const ref = await versioned.context.port.stat(basePath);
  if (!ref.ok) {
    if (ref.error.code === "not_found") {
      return writeToolError(
        command,
        fromMessage(source, DOCUMENT_NOT_FOUND_MESSAGE),
        "document_not_found",
      );
    }
    return writeToolError(
      command,
      fromMessage(source, refusalMessage({ kind: "context", error: ref.error })),
    );
  }
  if (ref.value.kind === "tracked" && !ref.value.documentId) {
    return writeToolError(
      command,
      fromMessage(source, refusalMessage({ kind: "document_id_missing" })),
    );
  }
  return {
    ref: ref.value,
    address: {
      documentId: ref.value.documentId ?? "",
      uri: ref.value.uri,
      filePath: ref.value.uri,
      ...(fragment === undefined ? {} : { fragment }),
    },
  };
}

export async function readTrackedCopySource(
  deps: ToolWiringDeps,
  principal: Principal,
  command: "insert" | "replace" | "copy",
  source: CopySource,
  address: ResolvedDocumentAddress,
  ctx: Pick<ToolHandlerContext, "threadId" | "turnId" | "responseIdentity">,
): Promise<CopiedSource | WriteToolErrorOutput> {
  const grant = await documentGrant(deps, principal, command, address, "read");
  if (isToolError(grant)) {
    return writeToolError(command, fromMessage(source, grant.output.message ?? ""));
  }
  const outcome = await readDocument(
    deps,
    grant,
    address,
    {
      ...(source.in !== undefined ? { selection: { in: source.in } } : {}),
      ...(source.version ? { version: source.version } : {}),
      includeNodes: true,
    },
    // Never the write's tool call id here: it keys the write's idempotency cache
    { threadId: ctx.threadId, turnId: ctx.turnId, responseIdentity: ctx.responseIdentity },
  );
  if (outcome.isError) {
    return {
      isError: true,
      output: {
        ...outcome.result,
        command,
        message: fromMessage(source, outcome.result.message ?? outcome.result.status),
      },
    };
  }
  const version = outcome.result.read?.version ?? grant.destination.kind;
  return {
    nodes: [...(outcome.nodes ?? [])],
    sourceDocumentId: address.documentId,
    wholeDocument: source.in === undefined && address.fragment === undefined,
    aheadSettlements: outcome.aheadSettlements ?? new Map(),
    copiedFrom: { uri: address.uri, version, revision: outcome.revision },
  };
}

export function binaryCopySelectionMessage(
  source: CopySource,
  address: ResolvedDocumentAddress,
): string | undefined {
  if (address.fragment !== undefined) {
    return refusalMessage({ kind: "binary_copy_selection", field: "#fragment" });
  }
  if (source.in !== undefined)
    return refusalMessage({ kind: "binary_copy_selection", field: "from.in" });
  return undefined;
}

export function fromMessage(source: CopySource, message: string): string {
  return `from ${source.path}: ${message}`;
}

export async function copyBinary(
  deps: ToolWiringDeps,
  context: ResolvedModelContextPort,
  input: Extract<WriteToolInput, { command: "copy" }>,
  source: BinaryFileRef,
  sourceGrant: FileGrant<"read">,
  ctx: Pick<ToolHandlerContext, "threadId" | "turnId" | "agentSlug">,
) {
  const destinationUri = splitDocumentFile(input.path).filePath;
  const copied = await copyBinaryDocument({
    port: context.port,
    objectStore: deps.objectStore,
    release: deps.release,
    source,
    sourceGrant,
    origin: { type: "agent", agentSlug: ctx.agentSlug, threadId: ctx.threadId, turnId: ctx.turnId },
    destinationUri,
    copiedFrom: { uri: source.uri, version: "live", revision: null },
  });
  if (!copied.ok) {
    return writeToolError(input.command, refusalMessage({ kind: "context", error: copied.error }));
  }
  const destination = copied.value.placement;
  return {
    output: modelResult({
      command: "copy",
      status: "success",
      payload: {
        path: copied.value.uri,
        destination,
        ...(destination === "draft"
          ? { draftWork: context.resolution.primaryWorkAuthority?.workHandle ?? "/" }
          : {}),
        copied: { from: source.uri },
      },
    }),
  };
}
