import { z } from "zod";
import { isAddressRoot, parseToolAddress } from "../address.js";
import type { DocumentId, FolderId, UserId } from "../ids.js";
import { parseRequestId } from "../request-id.js";
import type { ThreadId, TurnId } from "../runtime/index.js";
import type { JsonObject, JsonValue, StoredMediaPart } from "../threads/index.js";
import { documentFileTypeFor, filetypeForPath } from "./filetype.js";

export type ReferenceOccurrence =
  | {
      type: "reference";
      kind: "document";
      text: string;
      documentId: DocumentId;
      uri: string;
    }
  | {
      type: "reference";
      kind: "folder";
      text: string;
      folderId: FolderId;
      uri: string;
    };

export type SkillOccurrence = {
  type: "skill";
  text: string;
  slug: string;
  name: string;
  description: string;
};

export const FOLDED_SUMMARY_MAX_LENGTH = 240;

export type FoldedOccurrence = {
  type: "folded";
  summary: string;
  text: string;
};

export type UserMessageBlock =
  | { type: "text"; text: string }
  | ReferenceOccurrence
  | SkillOccurrence
  | FoldedOccurrence;

export type AdmittedMessageBlock =
  | Exclude<UserMessageBlock, ReferenceOccurrence>
  | (ReferenceOccurrence & { unavailable?: true })
  | ({
      type: "image";
      documentId: DocumentId;
      uri: string;
    } & Pick<
      StoredMediaPart,
      "mediaType" | "sizeBytes" | "name" | "chatCopy" | "dimensions" | "previewDimensions"
    >);

function isSingleLinkDestination(dest: string): boolean {
  if (!dest) return false;
  if (dest.startsWith("<") && dest.endsWith(">")) {
    for (let i = 1; i < dest.length - 1; i++) {
      if (dest[i] === "\\") {
        i += 1;
        continue;
      }
      if (dest[i] === "<" || dest[i] === ">" || dest[i] === "\r" || dest[i] === "\n") return false;
    }
    return true;
  }
  let depth = 0;
  for (const ch of dest) {
    if (/\s/.test(ch)) return false;
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

export function referenceLabelText(text: string): string {
  if (!text.startsWith("[") || !text.endsWith(")")) return text;
  for (let i = 1; i < text.length - 1; i++) {
    if (text[i] === "\\") {
      i += 1;
      continue;
    }
    if (text[i] === "]") {
      if (text[i + 1] !== "(") return text;
      const label = text.slice(1, i);
      const dest = text.slice(i + 2, -1);
      return label.length > 0 && isSingleLinkDestination(dest) ? label : text;
    }
  }
  return text;
}

export type UnavailableReferenceKind = "image-not-sent" | "file-not-sent" | "no-longer-available";

export function classifyUnavailableReference(reference: {
  kind: "document" | "folder";
  uri: string;
  exists?: boolean;
}): UnavailableReferenceKind {
  if (reference.kind === "folder") return "no-longer-available";
  const address = parseToolAddress(reference.uri);
  const isUpload = address?.mount.kind === "uploads";
  if (!isUpload && !reference.exists) return "no-longer-available";
  const path = address?.path ?? null;
  const isImage = Boolean(
    path && documentFileTypeFor({ filetype: filetypeForPath(path), mimeType: "" }) === "image",
  );
  return isImage ? "image-not-sent" : "file-not-sent";
}

export function unavailableReferenceModelText(
  reference: Pick<ReadReferenceOccurrence, "kind" | "uri" | "text">,
  options?: { exists?: boolean },
): string {
  const label = referenceLabelText(reference.text);
  switch (
    classifyUnavailableReference({
      kind: reference.kind,
      uri: reference.uri,
      exists: options?.exists,
    })
  ) {
    case "image-not-sent":
      return `[${label}: image was not included]`;
    case "file-not-sent":
      return `[${label}: file was not included]`;
    case "no-longer-available":
      return `[${label}: no longer available]`;
  }
}

export function userTextBlockModelText(block: {
  blockType: string;
  content: unknown;
  textContent?: string | null;
}): string | null {
  if (block.blockType !== "text") return null;
  const reference = referenceOccurrenceContent(block);
  if (reference) {
    return reference.unavailable ? unavailableReferenceModelText(reference) : reference.text;
  }
  return block.textContent ? block.textContent : null;
}

type StoredUserBlock = { blockType: string; content: unknown; textContent?: string | null };

// A writer message is stored as one text block per chip; every reader of a user turn
// (prompt, harness, thread_history) must see it as one text so the sentence isn't split.
export function userTurnRuns<B extends StoredUserBlock>(
  blocks: readonly B[],
): Array<{ kind: "text"; text: string } | { kind: "block"; block: B }> {
  const runs: Array<{ kind: "text"; text: string } | { kind: "block"; block: B }> = [];
  for (const block of blocks) {
    if (block.blockType !== "text") {
      runs.push({ kind: "block", block });
      continue;
    }
    const value = userTextBlockModelText(block);
    if (!value) continue;
    const last = runs.at(-1);
    if (last?.kind === "text") last.text += value;
    else runs.push({ kind: "text", text: value });
  }
  return runs;
}

function assertNever(value: never): never {
  throw new Error(`Unexpected block variant: ${JSON.stringify(value)}`);
}

export function userMessageTurnBlock(block: AdmittedMessageBlock): {
  blockType: "text" | "media";
  content: JsonValue;
} {
  switch (block.type) {
    case "text":
      return { blockType: "text", content: block.text };
    case "image":
      return {
        blockType: "media",
        content: {
          type: "media",
          ref: { documentId: block.documentId, uri: block.uri },
          mediaType: block.mediaType,
          sizeBytes: block.sizeBytes,
          name: block.name,
          ...(block.chatCopy ? { chatCopy: block.chatCopy } : {}),
          ...(block.dimensions ? { dimensions: block.dimensions } : {}),
          ...(block.previewDimensions ? { previewDimensions: block.previewDimensions } : {}),
        } satisfies StoredMediaPart,
      };
    case "reference":
    case "skill":
    case "folded":
      return { blockType: "text", content: { ...block } };
    default:
      return assertNever(block);
  }
}

export function userMessageBlocksFromTurn(
  blocks: readonly {
    blockType: string;
    content: unknown;
    textContent?: string | null;
    sequence?: number;
  }[],
): UserMessageBlock[] {
  const ordered = [...blocks].sort((left, right) => (left.sequence ?? 0) - (right.sequence ?? 0));
  return ordered.flatMap((block): UserMessageBlock[] => {
    if (block.blockType !== "text") return [];
    if (typeof block.content === "string") return [{ type: "text", text: block.content }];
    const reference = referenceOccurrenceContent(block);
    if (reference) {
      if (reference.unavailable)
        return [{ type: "text", text: referenceLabelText(reference.text) }];
      if (reference.kind === "folder") return [reference];
      const { read: _read, ...document } = reference;
      return [document];
    }
    const skill = skillOccurrenceContent(block);
    if (skill) return [skill];
    const folded = foldedOccurrenceContent(block);
    if (folded) return [folded];
    return typeof block.textContent === "string" && block.textContent.length > 0
      ? [{ type: "text", text: block.textContent }]
      : [];
  });
}

export type SubmittedReference =
  | { kind: "document"; documentId: DocumentId; uri: string }
  | { kind: "folder"; folderId: FolderId; uri: string };

export type AdmissionFingerprint = string;

export type UserTurnAdmissionInput = {
  actorUserId: UserId;
  threadId: ThreadId;
  submissionId: string;
  blocks: unknown;
  references: readonly SubmittedReference[];
  activatedSkillSlugs?: readonly string[];
  editOfTurnId?: TurnId;
};

export const admissionReceiptShape = {
  threadId: z.string().min(1),
  userTurnId: z.string().min(1),
  runStateVersion: z
    .string()
    .regex(/^(0|[1-9]\d*)$/)
    .nullable(),
  resumeAfterSeq: z.string().regex(/^(0|[1-9]\d*)$/),
  snapshotFloorNextSeq: z.string().regex(/^(0|[1-9]\d*)$/),
};
export const admissionLookupSchema = z.discriminatedUnion("kind", [
  z.object({
    ...admissionReceiptShape,
    kind: z.enum(["accepted", "already-accepted"]),
    submissionId: z.string().min(1),
  }),
  z.object({ kind: z.literal("not-seen"), submissionId: z.string().min(1) }),
  z.object({
    kind: z.enum(["rejected", "retired"]),
    submissionId: z.string().min(1),
    code: z.string(),
  }),
]) satisfies z.ZodType<AdmissionLookup>;

export type AcceptedAdmission = {
  kind: "accepted" | "already-accepted";
  threadId: ThreadId;
  submissionId: string;
  userTurnId: TurnId;
  runStateVersion: string | null;
  resumeAfterSeq: string;
  snapshotFloorNextSeq: string;
  handedBack?: { userTurnId: string; blocks: UserMessageBlock[] }[];
};

export type AdmissionLookup =
  | AcceptedAdmission
  | { kind: "rejected"; submissionId: string; code: string }
  | { kind: "retired"; submissionId: string; code: string }
  | { kind: "not-seen"; submissionId: string };

export type AdmissionLookupRequest = Pick<
  UserTurnAdmissionInput,
  "actorUserId" | "threadId" | "submissionId"
>;
export type RetireAdmissionRequest = AdmissionLookupRequest;
export type RetireAdmissionResult =
  | { kind: "retired"; submissionId: string; code: "retired" }
  | AcceptedAdmission
  | { kind: "rejected"; submissionId: string; code: string };

export type UserTurnAdmissionResult = Exclude<AdmissionLookup, { kind: "not-seen" }>;

export type ReadReferenceOccurrence =
  | (Extract<ReferenceOccurrence, { kind: "document" }> & {
      unavailable?: true;
      read?: {
        result: JsonValue;
        revision: string | null;
        input?: JsonObject;
        media?: JsonValue;
        instructionsText?: string;
      };
    })
  | (Extract<ReferenceOccurrence, { kind: "folder" }> & { unavailable?: true });

export function referenceOccurrenceContent(block: {
  blockType: unknown;
  content: unknown;
}): ReadReferenceOccurrence | null {
  if (
    block.blockType !== "text" ||
    !block.content ||
    typeof block.content !== "object" ||
    Array.isArray(block.content)
  ) {
    return null;
  }
  const content = block.content as Record<string, unknown>;
  const keys = Object.keys(content)
    .filter((key) => key !== "read" && key !== "unavailable")
    .sort();
  const identityKey = content.kind === "folder" ? "folderId" : "documentId";
  if (
    keys.length !== 5 ||
    ![identityKey, "kind", "text", "type", "uri"]
      .sort()
      .every((key, index) => keys[index] === key) ||
    content.type !== "reference" ||
    (content.kind !== "document" && content.kind !== "folder") ||
    typeof content.text !== "string" ||
    content.text.length === 0 ||
    typeof content[identityKey] !== "string" ||
    !parseRequestId(content[identityKey]) ||
    typeof content.uri !== "string"
  ) {
    return null;
  }
  if ("unavailable" in content) {
    if (content.unavailable !== true || "read" in content) {
      return null;
    }
  }
  if ("read" in content) {
    if (content.kind !== "document") return null;
    const read = content.read;
    if (
      !read ||
      typeof read !== "object" ||
      Array.isArray(read) ||
      Object.keys(read).filter(
        (key) => key !== "input" && key !== "media" && key !== "instructionsText",
      ).length !== 2 ||
      ("input" in read &&
        (!read.input || typeof read.input !== "object" || Array.isArray(read.input))) ||
      ("instructionsText" in read && typeof read.instructionsText !== "string") ||
      !("result" in read) ||
      read.result === undefined ||
      !("revision" in read) ||
      (read.revision !== null && typeof read.revision !== "string")
    )
      return null;
  }
  const parsedUri = parseToolAddress(content.uri);
  if (!parsedUri || isAddressRoot(parsedUri) || parsedUri.normalized !== content.uri) {
    return null;
  }
  return content as ReadReferenceOccurrence;
}

export function skillOccurrenceContent(block: {
  blockType: unknown;
  content: unknown;
}): SkillOccurrence | null {
  if (
    block.blockType !== "text" ||
    !block.content ||
    typeof block.content !== "object" ||
    Array.isArray(block.content)
  ) {
    return null;
  }
  const content = block.content as Record<string, unknown>;
  const keys = Object.keys(content).sort();
  if (
    keys.length !== 5 ||
    !["description", "name", "slug", "text", "type"].every((key, index) => keys[index] === key) ||
    content.type !== "skill" ||
    typeof content.slug !== "string" ||
    content.slug.length === 0 ||
    typeof content.name !== "string" ||
    typeof content.description !== "string" ||
    typeof content.text !== "string" ||
    content.text !== `/${content.slug}`
  ) {
    return null;
  }
  return content as SkillOccurrence;
}

export function foldedOccurrenceContent(block: {
  blockType: unknown;
  content: unknown;
}): FoldedOccurrence | null {
  if (
    block.blockType !== "text" ||
    !block.content ||
    typeof block.content !== "object" ||
    Array.isArray(block.content)
  ) {
    return null;
  }
  const content = block.content as Record<string, unknown>;
  const keys = Object.keys(content).sort();
  if (
    keys.length !== 3 ||
    !["summary", "text", "type"].every((key, index) => keys[index] === key) ||
    content.type !== "folded" ||
    typeof content.summary !== "string" ||
    content.summary.trim().length === 0 ||
    content.summary.length > FOLDED_SUMMARY_MAX_LENGTH ||
    typeof content.text !== "string" ||
    content.text.trim().length === 0
  ) {
    return null;
  }
  return content as FoldedOccurrence;
}
