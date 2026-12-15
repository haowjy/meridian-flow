import { referenceOccurrenceContent } from "@meridian/contracts/protocol";
import type { TurnId } from "@meridian/contracts/runtime";
import {
  type Block,
  mediaRefAddress,
  type StoredMediaPart,
  type Thread,
  type ToolContentPart,
} from "@meridian/contracts/threads";
import {
  fitMedia,
  inlineMediaBytes,
  type MediaCandidate,
  type MediaPart,
  type ModelInfo,
  mediaKind,
  PDF_PAGE_TOKENS,
} from "@meridian-flow/runtime/gateway";
import type { MediaContextBreak } from "../../threads/index.js";
import {
  type LinkWindow,
  MediaResolutionError,
  type MediaResolverPort,
  type ResolvedMedia,
} from "../ports/media-resolver.js";

const REMOVED_FOR_LIMITS = "Removed from the request to stay within the model's media limits.";

const PDF_CONTEXT_SHARE = 0.5;

/**
 * Permissive fallback for unknown or custom model slugs: allows all media modalities
 * while keeping a conservative pre-flight image resize cap so oversized images use previews.
 */
const PERMISSIVE_UNKNOWN_MODEL: MediaModel = {
  id: "unknown",
  wire: "openai-compatible",
  imageLinks: true,
  inputModalities: ["text", "image", "pdf", "audio", "video"],
  contextWindow: 128_000,
  mediaLimits: {
    maxSide: 2048,
    maxImageBytes: 7_500_000,
  },
};

function refusalReason(model: MediaModel, candidate: MediaCandidate, inlineLimit: number): string {
  const kind = mediaKind(candidate.mediaType);
  if (kind === null) {
    return `Not sent: ${candidate.mediaType} files are not supported.`;
  }
  if (!model.inputModalities.includes(kind)) {
    if (kind === "image") {
      return "Not sent: this model does not accept image input. Tell the writer, or switch to a vision model.";
    }
    if (kind === "pdf") {
      return "Not sent: this model does not accept PDF input. Tell the writer, or switch to a model that accepts PDFs.";
    }
    return `Not sent: this model does not accept ${kind} input.`;
  }
  if (
    kind === "pdf" &&
    candidate.pages !== undefined &&
    candidate.pages * PDF_PAGE_TOKENS > model.contextWindow * PDF_CONTEXT_SHARE
  ) {
    return "Not sent: this PDF has too many pages for this model's context window.";
  }
  const limits = model.mediaLimits;
  const sizeBytes = candidate.sizeBytes ?? 0;
  if (
    (kind === "image" &&
      ((limits?.maxImageBytes !== undefined && sizeBytes > limits.maxImageBytes) ||
        (limits?.maxTotalImageBytes !== undefined && sizeBytes > limits.maxTotalImageBytes))) ||
    (model.maxLinkBytes !== undefined && sizeBytes > model.maxLinkBytes) ||
    inlineMediaBytes(sizeBytes) > inlineLimit
  ) {
    return "Not sent: exceeds this model's file size limit.";
  }
  if (
    kind === "image" &&
    candidate.longSide !== undefined &&
    ((limits?.maxSide !== undefined && candidate.longSide > limits.maxSide) ||
      (limits?.manyImages !== undefined && candidate.longSide > limits.manyImages.maxSide))
  ) {
    return "Not sent: image dimensions exceed this model's limit.";
  }
  if (candidate.inToolResult) {
    return "Not sent: this model cannot read this file inside a tool result.";
  }
  if (kind === "image") {
    return `Not sent: this model does not accept ${candidate.mediaType} images.`;
  }
  return "Not sent: this file cannot be sent to this model.";
}

/**
 * Flow's own bound on inline media in one request, not a provider fact: it keeps server memory and
 * request size in check where the provider documents no request size. Providers with a documented
 * size use that instead.
 */
export const INLINE_MEDIA_BYTES = 20 * 1024 * 1024;

export interface MediaInclusionDecision {
  blockId: string;
  partIndex: number;
  included: boolean;
  decidedByCompaction?: true;
}

export interface CompactionMediaProjectionMode {
  kind: "compaction";
  candidates: ReadonlySet<string>;
  decidingTurnId: TurnId;
}

export interface MediaContextProjection {
  blocks: Block[];
  decisions: MediaInclusionDecision[];
  breaks: MediaContextBreak[];
}

export type MediaModel = Pick<
  ModelInfo,
  | "id"
  | "wire"
  | "inputModalities"
  | "maxLinkBytes"
  | "mediaLimits"
  | "imageLinks"
  | "contextWindow"
>;

export function mediaUnitKey(blockId: string, partIndex: number): string {
  return `${blockId}\0${partIndex}`;
}

interface MediaUnit {
  partIndex: number;
  part: StoredMediaPart;
  inToolResult: boolean;
}

function isStoredMedia(value: unknown): value is StoredMediaPart {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { type?: unknown }).type === "media" &&
    "ref" in (value as object)
  );
}

function toolResultParts(block: Block): ToolContentPart[] | null {
  if (block.blockType !== "tool_result") return null;
  const content = block.content as { content?: unknown } | null;
  return Array.isArray(content?.content) ? (content.content as ToolContentPart[]) : null;
}

const asBlockContent = (value: unknown) => value as Block["content"];

function isImageDimensions(value: unknown): value is { width: number; height: number } {
  return (
    !!value &&
    typeof value === "object" &&
    typeof (value as { width?: unknown }).width === "number" &&
    typeof (value as { height?: unknown }).height === "number"
  );
}

function referencedMedia(block: Block): StoredMediaPart | null {
  const reference = referenceOccurrenceContent(block);
  if (reference?.kind !== "document" || !reference.read) return null;
  const file = (reference.read.result as { file?: Record<string, unknown> } | null)?.file;
  return file?.given === "media"
    ? {
        type: "media",
        ref: { documentId: file.documentId as string, uri: file.uri as string },
        mediaType: file.mediaType as string,
        sizeBytes: file.sizeBytes as number,
        ...(typeof file.pageCount === "number" ? { pageCount: file.pageCount } : {}),
        name: file.name as string,
        ...(isChatCopy(file.chatCopy) ? { chatCopy: file.chatCopy } : {}),
        ...(isImageDimensions(file.dimensions) ? { dimensions: file.dimensions } : {}),
        ...(isImageDimensions(file.previewDimensions)
          ? { previewDimensions: file.previewDimensions }
          : {}),
      }
    : null;
}

function isChatCopy(value: unknown): value is { key: string } {
  return !!value && typeof (value as { key?: unknown }).key === "string";
}

export function mediaUnits(block: Block): MediaUnit[] {
  if (block.blockType === "media") {
    return isStoredMedia(block.content)
      ? [{ partIndex: 0, part: block.content, inToolResult: false }]
      : [];
  }
  const mentioned = referencedMedia(block);
  if (mentioned) return [{ partIndex: 0, part: mentioned, inToolResult: false }];
  return (toolResultParts(block) ?? []).flatMap((part, partIndex) =>
    isStoredMedia(part) ? [{ partIndex, part, inToolResult: true }] : [],
  );
}

export function describeMedia(part: StoredMediaPart, why?: string): string {
  return `\n[${part.name}: ${part.mediaType}, ${part.sizeBytes} bytes${why ? `. ${why}` : ""}]`;
}

export async function projectMediaBlocksForModel(input: {
  thread: Pick<Thread, "id" | "projectId" | "userId">;
  blocks: readonly Block[];
  inclusions?: ReadonlyMap<string, boolean>;
  model: MediaModel | null;
  /** Bytes of the request outside its media: the provider's request size limit leaves this much less for them. Called only when a limit needs it. */
  textBytes?: () => number;
  media: MediaResolverPort;
  window: LinkWindow;
  mode?: CompactionMediaProjectionMode;
  signal?: AbortSignal;
}): Promise<MediaContextProjection> {
  input.signal?.throwIfAborted();
  const context = {
    threadId: input.thread.id,
    projectId: input.thread.projectId,
    actorUserId: input.thread.userId,
  };
  const reads = new Map<string, ResolvedMedia | null>();
  interface Entry {
    order: number;
    block: Block;
    unit: MediaUnit;
    file: ResolvedMedia;
    included: boolean;
    reAdmissionCandidate: boolean;
  }
  const entries: Entry[] = [];
  const readable: Omit<Entry, "order">[] = [];
  const decisionByKey = new Map<string, MediaInclusionDecision>();
  const reAdmissionByKey = new Map<string, MediaInclusionDecision>();
  const descriptions = new Map<string, string>();
  const cantView = new Set<string>();
  const breaks: MediaContextBreak[] = [];
  let diagnosedOmission = false;
  const unavailableReason = (included: boolean | undefined) =>
    included === true ? "asset_unavailable" : "asset_unavailable_first_sight";
  const decide = (blockId: string, partIndex: number, included: boolean) =>
    decisionByKey.set(mediaUnitKey(blockId, partIndex), { blockId, partIndex, included });

  for (const block of input.blocks) {
    for (const unit of mediaUnits(block)) {
      input.signal?.throwIfAborted();
      const key = mediaUnitKey(block.id, unit.partIndex);
      const includedDecision = input.inclusions?.get(key);
      const reAdmissionCandidate =
        input.mode?.kind === "compaction" &&
        includedDecision === false &&
        input.mode.candidates.has(key);
      if (includedDecision === false && !reAdmissionCandidate) {
        descriptions.set(key, describeMedia(unit.part, REMOVED_FOR_LIMITS));
        continue;
      }

      const ref = unit.part.ref;
      const readKey = unit.part.chatCopy?.key ?? ("documentId" in ref ? ref.documentId : ref.url);
      let file = reads.get(readKey);
      if (file === undefined) {
        try {
          file = await input.media.resolve(context, unit.part, input.window);
        } catch (error) {
          if (!reAdmissionCandidate || !(error instanceof MediaResolutionError)) throw error;
          input.signal?.throwIfAborted();
          continue;
        }
        input.signal?.throwIfAborted();
        reads.set(readKey, file);
      }

      if (!file || !Number.isFinite(file.sizeBytes) || file.sizeBytes < 0) {
        if (reAdmissionCandidate) {
          if (file) throw new Error("Media resolver returned an invalid size");
          continue;
        }
        decide(block.id, unit.partIndex, false);
        descriptions.set(key, describeMedia(unit.part, "No longer available."));
        breaks.push({
          blockId: block.id,
          uri: mediaRefAddress(unit.part.ref),
          mediaType: unit.part.mediaType,
          reason: unavailableReason(includedDecision),
        });
        diagnosedOmission = true;
        continue;
      }

      readable.push({
        block,
        unit,
        file,
        included: includedDecision === true,
        reAdmissionCandidate,
      });
    }
  }

  const model = input.model ?? PERMISSIVE_UNKNOWN_MODEL;
  const limits = model.mediaLimits;
  // A longer side is read from storage (once per file, then remembered), and only for a model with
  // a rule that depends on it.
  const sides = new Map<ResolvedMedia, { original?: number; preview?: number }>();
  const unmeasured = new Map<ResolvedMedia, MediaResolutionError>();
  if (limits?.maxSide !== undefined || limits?.manyImages)
    await Promise.all(
      readable
        .filter(({ file }) => mediaKind(file.mediaType) === "image")
        .map(async ({ file }) => {
          try {
            sides.set(file, {
              original: await file.longSide("original"),
              preview: file.preview ? await file.longSide("preview") : undefined,
            });
          } catch (error) {
            if (!(error instanceof MediaResolutionError)) throw error;
            unmeasured.set(file, error);
          }
        }),
    );
  const candidateOf = ({ file, unit }: Pick<Entry, "file" | "unit">): MediaCandidate => {
    const side = sides.get(file);
    return {
      mediaType: file.mediaType,
      sizeBytes: file.sizeBytes,
      ...(unit.part.pageCount === undefined ? {} : { pages: unit.part.pageCount }),
      ...(unit.inToolResult ? { inToolResult: true as const } : {}),
      ...(side?.original === undefined ? {} : { longSide: side.original }),
      ...(file.preview
        ? {
            preview: {
              mediaType: file.preview.mediaType,
              sizeBytes: file.preview.sizeBytes,
              ...(side?.preview === undefined ? {} : { longSide: side.preview }),
            },
          }
        : {}),
    };
  };
  let textBytesMemo: number | undefined;
  const textBytes = () => (textBytesMemo ??= input.textBytes?.() ?? 0);
  const fitOf = (set: readonly Pick<Entry, "file" | "unit">[], share = 1) =>
    fitMedia(model, set.map(candidateOf), {
      textBytes,
      inlineBytes: INLINE_MEDIA_BYTES,
      share,
    });
  const refuse = (blockId: string, unit: MediaUnit, file: ResolvedMedia) => {
    const key = mediaUnitKey(blockId, unit.partIndex);
    const inlineLimit =
      limits?.maxRequestBytes === undefined
        ? INLINE_MEDIA_BYTES
        : Math.max(0, limits.maxRequestBytes - textBytes());
    const reason = refusalReason(model, candidateOf({ file, unit }), inlineLimit);
    descriptions.set(key, describeMedia(unit.part, reason));
    cantView.add(key);
  };

  for (const candidate of readable) {
    const fault = unmeasured.get(candidate.file);
    if (fault) {
      // A storage fault reading a re-admission candidate's head leaves it out, as a fault resolving it does.
      if (!candidate.reAdmissionCandidate) throw fault;
      continue;
    }
    const choice = fitOf([candidate]).choices[0];
    if (choice?.send === "none") refuse(candidate.block.id, candidate.unit, candidate.file);
    else entries.push({ ...candidate, order: entries.length });
  }

  const entryOf = (entry: Entry) => mediaUnitKey(entry.block.id, entry.unit.partIndex);
  // The entries already in the request, with the one being considered. `share` of the model's limits:
  // 1 is the limit, less leaves room for the next arrivals.
  const fits = (entry: Entry, share: number) =>
    fitOf([...entries.filter((candidate) => candidate.included), entry], share).fits;
  const evict = (entry: Entry) => {
    entry.included = false;
    decide(entry.block.id, entry.unit.partIndex, false);
    descriptions.set(entryOf(entry), describeMedia(entry.unit.part, REMOVED_FOR_LIMITS));
    breaks.push({
      blockId: entry.block.id,
      uri: mediaRefAddress(entry.unit.part.ref),
      mediaType: entry.unit.part.mediaType,
      reason: "budget_eviction",
    });
  };

  for (const entry of entries) {
    if (entry.reAdmissionCandidate) continue;
    if (input.inclusions?.get(entryOf(entry)) === true) continue;
    if (!fits(entry, 1)) {
      while (!fits(entry, 0.5)) {
        const oldest = entries.find(
          (candidate) =>
            candidate.included && !candidate.reAdmissionCandidate && candidate.order < entry.order,
        );
        if (!oldest) break;
        evict(oldest);
      }
    }
    if (!fits(entry, 1)) {
      decide(entry.block.id, entry.unit.partIndex, false);
      descriptions.set(
        entryOf(entry),
        describeMedia(entry.unit.part, "Not included: the request is at the model's media limits."),
      );
      diagnosedOmission = true;
      continue;
    }
    entry.included = true;
    decide(entry.block.id, entry.unit.partIndex, true);
  }

  for (const entry of entries
    .filter((candidate) => candidate.reAdmissionCandidate)
    .sort((left, right) => right.order - left.order)) {
    if (!fits(entry, 1)) continue;
    entry.included = true;
    reAdmissionByKey.set(entryOf(entry), {
      blockId: entry.block.id,
      partIndex: entry.unit.partIndex,
      included: true,
      decidedByCompaction: true,
    });
  }
  for (const entry of entries) {
    if (!entry.included) {
      const key = entryOf(entry);
      if (!descriptions.has(key))
        descriptions.set(key, describeMedia(entry.unit.part, REMOVED_FOR_LIMITS));
    }
  }

  // What goes out is decided over the final set. Every entry passed `fits`, so a refusal here is a
  // file the set no longer needs to carry.
  const sending = entries.filter((entry) => entry.included);
  const choices = sending.length > 0 ? fitOf(sending).choices : [];
  const sent = new Map<string, MediaPart>();
  await Promise.all(
    sending.map(async (entry, index) => {
      const choice = choices[index] as (typeof choices)[number];
      if (choice.send === "none") {
        entry.included = false;
        if (entry.reAdmissionCandidate) reAdmissionByKey.delete(entryOf(entry));
        else refuse(entry.block.id, entry.unit, entry.file);
        return;
      }
      const source = await entry.file.source(choice.send, choice.transport);
      input.signal?.throwIfAborted();
      if (!source) {
        entry.included = false;
        if (entry.reAdmissionCandidate) {
          reAdmissionByKey.delete(entryOf(entry));
          return;
        }
        decide(entry.block.id, entry.unit.partIndex, false);
        descriptions.set(entryOf(entry), describeMedia(entry.unit.part, "No longer available."));
        breaks.push({
          blockId: entry.block.id,
          uri: mediaRefAddress(entry.unit.part.ref),
          mediaType: entry.unit.part.mediaType,
          reason: unavailableReason(input.inclusions?.get(entryOf(entry))),
        });
        diagnosedOmission = true;
        return;
      }
      const mediaType =
        choice.send === "preview" && entry.file.preview
          ? entry.file.preview.mediaType
          : entry.file.mediaType;
      sent.set(entryOf(entry), {
        type: "media",
        mediaType,
        filename: entry.unit.part.name,
        ...(entry.unit.part.pageCount === undefined
          ? {}
          : { pageCount: entry.unit.part.pageCount }),
        source,
      });
    }),
  );

  if (diagnosedOmission) {
    input.media.diagnose?.({
      threadId: input.thread.id,
      projectId: input.thread.projectId,
      reason: "unavailable_or_over_budget",
    });
  }

  const blocks = input.blocks.flatMap((block): Block[] => {
    const units = mediaUnits(block);
    if (units.length === 0) return [block];
    if (block.blockType === "media") {
      const key = mediaUnitKey(block.id, 0);
      const part = sent.get(key);
      if (part) return [{ ...block, content: asBlockContent(part) }];
      const description = cantView.has(key) ? descriptions.get(key) : undefined;
      return description
        ? [{ ...block, blockType: "text", textContent: description, content: description }]
        : [];
    }
    const reference = referenceOccurrenceContent(block);
    if (reference?.kind === "document" && reference.read) {
      const key = mediaUnitKey(block.id, 0);
      const shown = sent.get(key) ?? descriptions.get(key);
      return [
        shown === undefined
          ? block
          : {
              ...block,
              content: asBlockContent({ ...reference, read: { ...reference.read, media: shown } }),
            },
      ];
    }
    const parts = toolResultParts(block) ?? [];
    return [
      {
        ...block,
        content: asBlockContent({
          ...(block.content as object),
          content: parts.map((part, partIndex) => {
            const key = mediaUnitKey(block.id, partIndex);
            const description = descriptions.get(key);
            return (
              sent.get(key) ??
              (description === undefined ? part : { type: "text", text: description })
            );
          }),
        }),
      },
    ];
  });

  return {
    blocks,
    decisions:
      input.mode?.kind === "compaction"
        ? [...reAdmissionByKey.values(), ...decisionByKey.values()]
        : [...decisionByKey.values()],
    breaks,
  };
}
