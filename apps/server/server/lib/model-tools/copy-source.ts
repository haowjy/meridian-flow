import type { DocumentVersion, WriteOutcome } from "@meridian/agent-edit/integration";
import {
  DOCUMENT_NOT_FOUND_MESSAGE,
  formatDocumentFile,
  splitDocumentFile,
} from "@meridian/agent-edit/integration";
import { contextPortForThread } from "../../domains/context/context-port-resolution.js";
import type { ToolHandlerContext } from "../../domains/runtime/index.js";
import type { ResultEvidence } from "../../shared/model-evidence.js";
import { documentGrant } from "./file-access.js";
import { type ReadSelection, readDocument } from "./read-document.js";
import { evidenceOf } from "./shown-link-capture.js";
import { reachShown } from "./shown-paths.js";
import {
  contextErrorMessage,
  documentRevisionMetadata,
  isToolError,
  operationFailed,
  type ToolCall,
  type ToolWiringDeps,
  type WriteToolErrorOutput,
  writeToolError,
} from "./tool-context.js";

type CopySource = { path: string; in?: ReadSelection["in"]; version?: DocumentVersion };

export async function readCopySource(
  deps: ToolWiringDeps,
  call: ToolCall,
  source: CopySource,
  ctx: Pick<
    ToolHandlerContext,
    "threadId" | "turnId" | "responseIdentity" | "shownNames" | "frontiers"
  >,
): Promise<
  | { path: string; nodes: NonNullable<WriteOutcome["nodes"]> }
  | (WriteToolErrorOutput & {
      metadata?: ReturnType<typeof documentRevisionMetadata>;
      evidence?: ResultEvidence;
    })
> {
  const command = "edit";
  const fromMessage = (message: string) => `from ${source.path}: ${message}`;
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
  if (reached.gone) return writeToolError(command, fromMessage(reached.gone), "document_not_found");
  const { filePath: basePath, fragment } = splitDocumentFile(reached.path);
  const ref = await versioned.context.port.stat(basePath);
  if (!ref.ok) {
    if (ref.error.code === "not_found") {
      return writeToolError(command, fromMessage(DOCUMENT_NOT_FOUND_MESSAGE), "document_not_found");
    }
    return writeToolError(command, fromMessage(contextErrorMessage(command, ref.error)));
  }
  if (ref.value.kind !== "tracked")
    return writeToolError(
      command,
      fromMessage(operationFailed(command, "binary_file")),
      "binary_file",
    );
  if (!ref.value.documentId)
    return writeToolError(command, fromMessage(operationFailed(command, "document_id_missing")));
  const address = {
    documentId: ref.value.documentId,
    uri: ref.value.uri,
    filePath: ref.value.uri,
    ...(fragment === undefined ? {} : { fragment }),
  };
  const grant = await documentGrant(deps, call.principal, command, address, "read");
  if (isToolError(grant)) {
    return writeToolError(command, fromMessage(grant.output.message ?? ""));
  }
  const outcome = await readDocument(
    deps,
    grant,
    address,
    {
      ...(source.in !== undefined ? { selection: { in: source.in } } : {}),
      ...(source.version ? { version: source.version } : {}),
      includeNodes: true,
      ...(ctx.frontiers
        ? { planningFrontier: ctx.frontiers.planning, recordingFrontier: ctx.frontiers.recording }
        : {}),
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
        message: fromMessage(outcome.result.message ?? outcome.result.status),
      },
      ...(outcome.result.blocks?.length
        ? {
            metadata: documentRevisionMetadata(address, outcome.revision),
            evidence: evidenceOf(address.documentId, outcome),
          }
        : {}),
    };
  }
  return { path: formatDocumentFile(address), nodes: [...(outcome.nodes ?? [])] };
}
