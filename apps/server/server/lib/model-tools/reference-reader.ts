import { isReservedCommentPath } from "@meridian/contracts/address";
import type { JsonValue } from "@meridian/contracts/threads";
import type { ChatMediaPort, ReferenceReader } from "../../domains/runtime/index.js";
import { RESERVED_COMMENT_PATH_MESSAGE, readTrackedDocument } from "./document-tools.js";
import { type ToolWiringDeps, writeToolError } from "./tool-context.js";

export function createReferenceReader(
  deps: ToolWiringDeps,
  chatMedia: Pick<ChatMediaPort, "admit">,
): ReferenceReader {
  return {
    async read(reference, ctx) {
      if (isReservedCommentPath(reference.uri)) {
        const refused = writeToolError("read", RESERVED_COMMENT_PATH_MESSAGE, "invalid_write", {
          path: reference.uri,
        });
        return {
          result: JSON.parse(JSON.stringify(refused.output)) as JsonValue,
          revision: null,
        };
      }
      const outcome = await readTrackedDocument(deps, ctx.input ?? { path: reference.uri }, ctx, {
        expectedDocumentId: reference.documentId,
        placement: "user-message",
        ...(ctx.model ? { model: ctx.model } : {}),
        ...(ctx.recordingFrontier ? { recordingFrontier: ctx.recordingFrontier } : {}),
      });
      const result = JSON.parse(JSON.stringify(outcome.output)) as JsonValue;
      const file = (result as { file?: { given?: unknown; documentId?: unknown } } | null)?.file;
      if (file?.given === "media" && typeof file.documentId === "string") {
        const sent = await chatMedia.admit(ctx.threadId, file.documentId);
        if (sent?.chatCopy) Object.assign(file, { chatCopy: sent.chatCopy });
        if (sent?.dimensions) Object.assign(file, { dimensions: sent.dimensions });
        if (sent?.previewDimensions)
          Object.assign(file, { previewDimensions: sent.previewDimensions });
      }
      return {
        result,
        revision: outcome.revision,
        ...(outcome.evidence ? { evidence: outcome.evidence } : {}),
      };
    },
  };
}
