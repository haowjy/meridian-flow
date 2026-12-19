import {
  type AgentEditResultV1,
  formatDocumentFile,
  modelResult,
  type ReadToolInput,
  readStaticMarkdown,
  splitDocumentFile,
} from "@meridian/agent-edit/integration";
import type { DocumentId } from "@meridian/contracts";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { type ModelInfo, placeMedia } from "@meridian-flow/runtime/gateway";
import type { BinaryFileRef, InstructionTarget } from "../../domains/context/index.js";
import { PREVIEW_MIME_TYPE } from "../../domains/file-intake/image-preview.js";
import { countPdfPages } from "../../domains/file-intake/text/convert.js";
import { extractedText, type TextSource } from "../../domains/file-intake/text/extracted-text.js";
import { CONVERSION_LIMITS, ConversionRefused } from "../../domains/file-intake/text/limits.js";
import { objectStoreKeyFromStorageUrl, previewObjectKey } from "../../domains/storage/index.js";
import { documentGrant } from "./file-access.js";
import {
  isToolError,
  operationFailed,
  type ToolCall,
  type ToolWiringDeps,
  writeToolError,
} from "./tool-context.js";

export type ReadPlacement = "tool-result" | "user-message";

const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const EPUB_MIME_TYPE = "application/epub+zip";

const staticReader = { schema: buildDocumentSchema() };

type FileFacts = Omit<NonNullable<AgentEditResultV1["file"]>, "given">;
type Given = NonNullable<AgentEditResultV1["file"]>["given"];

export async function readBinaryFile(
  deps: ToolWiringDeps,
  call: ToolCall,
  input: ReadToolInput,
  model: ModelInfo | undefined,
  placement: ReadPlacement,
): Promise<{
  output: AgentEditResultV1;
  revision: null;
  isError?: true;
  instructionTargets?: readonly InstructionTarget[];
}> {
  const { filePath, fragment } = splitDocumentFile(input.path);
  const found = await call.context.port.stat(filePath);
  if (!found.ok || found.value.kind !== "binary" || !found.value.documentId)
    return {
      ...writeToolError("read", operationFailed("read", "file_unreadable"), "document_not_found", {
        path: input.path,
      }),
      revision: null,
    };
  const ref = found.value;
  const address = { documentId: ref.documentId as string, filePath: ref.uri };
  const grant = await documentGrant(deps, call.principal, "read", address, "read");
  if (isToolError(grant)) return { ...grant, revision: null };
  if (input.format === "edits")
    return {
      ...writeToolError("read", operationFailed("read", "binary_file"), "invalid_write", {
        path: ref.uri,
      }),
      revision: null,
    };

  const file = {
    documentId: ref.documentId as string,
    uri: ref.uri,
    name: leaf(ref.uri),
    mediaType: ref.mimeType.split(";")[0]?.trim().toLowerCase() || "application/octet-stream",
    sizeBytes: ref.sizeBytes ?? 0,
  };
  const describe = (reason: string): AgentEditResultV1 =>
    result(file, "description", {
      message: `${file.name} (${file.mediaType}, ${file.sizeBytes} bytes): ${reason}`,
    });

  const target: InstructionTarget = {
    documentId: file.documentId as DocumentId,
    uri: file.uri,
    marksSelfShown: true,
  };
  const isDocx = file.mediaType === DOCX_MIME_TYPE || ref.extension.toLowerCase() === "docx";
  const isEpub = file.mediaType === EPUB_MIME_TYPE || ref.extension.toLowerCase() === "epub";
  if (isDocx || isEpub) {
    const convertedRead = await readConvertedSiblings(
      deps,
      call,
      file,
      input,
      fragment,
      isDocx ? "docx" : "epub",
    );
    if (convertedRead) return done(convertedRead, target);
  }
  const source = textSource(ref, file.mediaType);
  if (source === "epub")
    return done(await text(deps, ref, file, input, fragment, "epub", describe), target);
  const where = placement === "tool-result" ? ({ inToolResult: true } as const) : {};
  if (file.mediaType === "application/pdf") {
    const pages = model
      ? await pdfMediaPages(deps, ref, file.mediaType, file.sizeBytes, model, where)
      : null;
    return done(
      pages !== null
        ? result({ ...file, pageCount: pages }, "media", {})
        : await text(deps, ref, file, input, fragment, "pdf", describe),
      target,
    );
  }
  if (file.mediaType.startsWith("image/")) {
    const previewKey = ref.hasPreview ? objectStoreKeyFromStorageUrl(ref.storageUrl) : null;
    const preview = previewKey
      ? await deps.objectStore.readHead(previewObjectKey(previewKey), 0)
      : null;
    const candidates = [
      { mediaType: file.mediaType, sizeBytes: file.sizeBytes },
      ...(preview?.ok
        ? [{ mediaType: PREVIEW_MIME_TYPE, sizeBytes: preview.value.sizeBytes }]
        : []),
    ];
    const viewable = candidates.some(
      (candidate) =>
        model !== undefined && placeMedia(model, { ...candidate, ...where }).transport !== "none",
    );
    return done(
      viewable ? result(file, "media", {}) : describe("this model can't view images of this kind."),
      target,
    );
  }
  return done(describe("this model can't read files of this type."), target);
}

function done(
  output: AgentEditResultV1,
  target: InstructionTarget,
): {
  output: AgentEditResultV1;
  revision: null;
  isError?: true;
  instructionTargets?: readonly InstructionTarget[];
} {
  return {
    output,
    revision: null,
    ...(output.status === "success"
      ? { instructionTargets: [target] }
      : { isError: true as const }),
  };
}

async function pdfMediaPages(
  deps: ToolWiringDeps,
  ref: BinaryFileRef,
  mediaType: string,
  sizeBytes: number,
  model: ModelInfo,
  where: { inToolResult?: true },
): Promise<number | null> {
  if (placeMedia(model, { mediaType, sizeBytes, ...where }).transport === "none") return null;
  const key = objectStoreKeyFromStorageUrl(ref.storageUrl);
  if (!key) return null;
  const original = await deps.objectStore.get(key, { maxBytes: CONVERSION_LIMITS.originalBytes });
  if (!original.ok) return null;
  const pages = await countPdfPages(original.value.bytes).catch((error: unknown) => {
    if (error instanceof ConversionRefused) return null;
    throw error;
  });
  if (pages === null) return null;
  return placeMedia(model, { mediaType, sizeBytes, pages, ...where }).transport === "none"
    ? null
    : pages;
}

function leaf(uri: string): string {
  return uri.slice(uri.lastIndexOf("/") + 1);
}

function textSource(ref: BinaryFileRef, mediaType: string): TextSource | null {
  return mediaType === "application/epub+zip" || ref.extension.toLowerCase() === "epub"
    ? "epub"
    : null;
}

async function readConvertedSiblings(
  deps: ToolWiringDeps,
  call: ToolCall,
  file: FileFacts,
  input: ReadToolInput,
  fragment: string | undefined,
  kind: "docx" | "epub",
): Promise<AgentEditResultV1 | null> {
  const siblings = await deps.chatUploads?.convertedSiblings(file.documentId);
  if (!siblings?.markdown) return null;
  const mdRead = await call.context.port.read(siblings.markdown.uri);
  if (!mdRead.ok) return null;
  let combined = mdRead.value.content;
  let commentsUri: string | null = null;
  if (siblings.comments) {
    const commentsRead = await call.context.port.read(siblings.comments.uri);
    if (commentsRead.ok && commentsRead.value.content.trim().length > 0) {
      commentsUri = siblings.comments.uri;
      combined = combined
        ? `${combined}\n\n---\n\n${commentsRead.value.content}`
        : commentsRead.value.content;
    }
  }
  const read = readStaticMarkdown({ ...staticReader, view: deps.documentView }, combined, {
    path: formatDocumentFile({ filePath: file.uri, fragment }),
    documentId: file.documentId,
    ...(input.in !== undefined ? { in: input.in } : {}),
    ...(input.around !== undefined ? { around: input.around } : {}),
    ...(input.format ? { format: input.format } : {}),
  }).result;
  if (read.status !== "success") return read;
  const siblingNote = commentsUri
    ? `also saved at ${siblings.markdown.uri}; Word comments at ${commentsUri}`
    : `also saved at ${siblings.markdown.uri}`;
  return {
    ...read,
    file: { ...file, given: "text" },
    notice: `This is the converted Markdown from ${file.name} (${siblingNote}). The original .${kind} stays at ${file.uri}.`,
  };
}

function result(file: FileFacts, given: Given, payload: { message?: string }): AgentEditResultV1 {
  return modelResult({
    command: "read",
    status: "success",
    payload: { path: file.uri, file: { ...file, given }, ...payload },
  });
}

async function text(
  deps: ToolWiringDeps,
  ref: BinaryFileRef,
  file: FileFacts,
  input: ReadToolInput,
  fragment: string | undefined,
  source: TextSource,
  describe: (reason: string) => AgentEditResultV1,
): Promise<AgentEditResultV1> {
  const label = source === "pdf" ? "PDF" : "EPUB";
  const extracted = await extractedText(deps.objectStore, { storageUrl: ref.storageUrl, source });
  if (!extracted.ok) {
    if (extracted.reason === "hostile")
      return writeToolError("read", operationFailed("read", extracted.reason), "invalid_write", {
        path: file.uri,
      }).output;
    if (extracted.reason === "too_large")
      return describe(`it can't be read as text: ${extracted.message}`);
    return describe(
      source === "pdf"
        ? `this model can't view PDFs and no text could be extracted: ${extracted.message}`
        : `no text could be extracted: ${extracted.message}`,
    );
  }
  const read = readStaticMarkdown(
    { ...staticReader, view: deps.documentView },
    extracted.markdown,
    {
      path: formatDocumentFile({ filePath: file.uri, fragment }),
      documentId: file.documentId,
      ...(input.in !== undefined ? { in: input.in } : {}),
      ...(input.around !== undefined ? { around: input.around } : {}),
      ...(input.format ? { format: input.format } : {}),
    },
  ).result;
  if (read.status !== "success") return read;
  const note = `This is the text extracted from the ${label} ${file.name}, not the file itself. Its layout, images and formatting are not shown.`;
  return {
    ...read,
    file: { ...file, given: "text" },
    notice: note,
  };
}
