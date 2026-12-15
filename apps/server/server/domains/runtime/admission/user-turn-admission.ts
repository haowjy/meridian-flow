import { createHash } from "node:crypto";
import { type LinkAddressKind, spellDocumentHref } from "@meridian/contracts";
import { isAddressRoot, parseToolAddress } from "@meridian/contracts/address";
import {
  type AcceptedAdmission,
  type AdmissionFingerprint,
  type AdmissionLookup,
  type AdmissionLookupRequest,
  type AdmittedMessageBlock,
  FOLDED_SUMMARY_MAX_LENGTH,
  type RetireAdmissionRequest,
  type RetireAdmissionResult,
  type SubmittedReference,
  type UserMessageBlock,
  type UserTurnAdmissionInput,
  type UserTurnAdmissionResult,
} from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { JsonValue } from "@meridian/contracts/threads";
import { markdownLinkDestination } from "@meridian/markup/links";
import type { ProjectContextAvailabilityPort } from "../../context/index.js";
import type { ThreadRepository } from "../../threads/index.js";
import { resolveThreadUserInvocableSkills } from "../loop/prompt/available-skills.js";
import type { ChatMediaPort } from "../ports/chat-media.js";

export class InvalidAdmissionError extends Error {
  readonly code = "invalid_message" as const;
}

export class AdmissionConflictError extends Error {
  readonly code = "idempotency_conflict" as const;
}

export type AuthorizedReference = SubmittedReference & {
  relationship: "reading" | "created";
};

export interface AdmissionRecordPort {
  lookup(threadId: string, submissionId: string): Promise<AdmissionRecord | null>;
  retire(request: RetireAdmissionRequest): Promise<RetireAdmissionResult>;
}

export interface AdmissionPersistencePort extends AdmissionRecordPort {
  insert(request: AdmissionLookupRequest, record: AdmissionRecord): Promise<void>;
}

export type AdmissionRecord =
  | { state: "rejected" | "retired"; fingerprint: AdmissionFingerprint | null; code: string }
  | { state: "accepted"; fingerprint: AdmissionFingerprint; response: AcceptedAdmission };

export interface AdmissionWriterProducer {
  enqueue(input: {
    admission: UserTurnAdmissionInput;
    text: string;
    fingerprint: AdmissionFingerprint;
    blocks: readonly AdmittedMessageBlock[];
    references: readonly AuthorizedReference[];
    userTurnMetadata?: JsonValue | null;
  }): Promise<UserTurnAdmissionResult>;
}

export interface UserTurnAdmission {
  admit(input: UserTurnAdmissionInput): Promise<UserTurnAdmissionResult>;
  lookup(request: AdmissionLookupRequest): Promise<AdmissionLookup>;
  retire(request: RetireAdmissionRequest): Promise<RetireAdmissionResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function canonicalUri(value: unknown, location: string): string {
  if (typeof value !== "string") throw new InvalidAdmissionError(`${location} must be a URI`);
  const parsed = parseToolAddress(value);
  if (!parsed || isAddressRoot(parsed)) {
    throw new InvalidAdmissionError(`${location} must be a canonical context URI`);
  }
  if (parsed.normalized !== value) {
    throw new InvalidAdmissionError(`${location} must already be canonical`);
  }
  return value;
}

function assertNever(value: never): never {
  throw new Error(`Unexpected block variant: ${JSON.stringify(value)}`);
}

function userMessageText(blocks: readonly (UserMessageBlock | AdmittedMessageBlock)[]): string {
  return blocks
    .map((block) => {
      switch (block.type) {
        case "image":
          return "";
        case "text":
        case "reference":
        case "skill":
        case "folded":
          return block.text;
        default:
          return assertNever(block);
      }
    })
    .join("");
}

export function parseUserMessageBlocks(value: unknown): UserMessageBlock[] {
  if (!Array.isArray(value)) throw new InvalidAdmissionError("blocks must be an array");
  const blocks: UserMessageBlock[] = [];
  for (const [index, candidate] of value.entries()) {
    if (!isRecord(candidate)) {
      throw new InvalidAdmissionError(`blocks[${index}] has an invalid shape`);
    }
    if (candidate.type === "text") {
      if (typeof candidate.text !== "string") {
        throw new InvalidAdmissionError(`blocks[${index}] has invalid text`);
      }
      if (candidate.text.length > 0) blocks.push({ type: "text", text: candidate.text });
      continue;
    }
    if (candidate.type === "reference" && candidate.kind === "document") {
      const documentId = parseIdentity(candidate.documentId);
      if (!documentId || typeof candidate.text !== "string" || candidate.text.length === 0) {
        throw new InvalidAdmissionError(`blocks[${index}] has invalid reference identity`);
      }
      blocks.push({
        type: "reference",
        kind: "document",
        text: candidate.text,
        documentId: documentId as Extract<UserMessageBlock, { kind: "document" }>["documentId"],
        uri: canonicalUri(candidate.uri, `blocks[${index}].uri`),
      });
      continue;
    }
    if (candidate.type === "reference" && candidate.kind === "folder") {
      const folderId = parseIdentity(candidate.folderId);
      if (!folderId || typeof candidate.text !== "string" || candidate.text.length === 0) {
        throw new InvalidAdmissionError(`blocks[${index}] has invalid reference identity`);
      }
      blocks.push({
        type: "reference",
        kind: "folder",
        text: candidate.text,
        folderId: folderId as Extract<UserMessageBlock, { kind: "folder" }>["folderId"],
        uri: canonicalUri(candidate.uri, `blocks[${index}].uri`),
      });
      continue;
    }
    if (candidate.type === "skill") {
      if (typeof candidate.slug !== "string" || candidate.slug.length === 0) {
        throw new InvalidAdmissionError(`blocks[${index}] has invalid skill identity`);
      }
      blocks.push({
        type: "skill",
        text: `/${candidate.slug}`,
        slug: candidate.slug,
        name: typeof candidate.name === "string" ? candidate.name : "",
        description: typeof candidate.description === "string" ? candidate.description : "",
      });
      continue;
    }
    if (candidate.type === "folded") {
      if (
        typeof candidate.summary !== "string" ||
        candidate.summary.trim().length === 0 ||
        candidate.summary.length > FOLDED_SUMMARY_MAX_LENGTH ||
        typeof candidate.text !== "string" ||
        candidate.text.trim().length === 0
      ) {
        throw new InvalidAdmissionError(`blocks[${index}] has invalid folded content`);
      }
      blocks.push({
        type: "folded",
        summary: candidate.summary,
        text: candidate.text,
      });
      continue;
    }
    throw new InvalidAdmissionError(`blocks[${index}] has an invalid shape`);
  }
  if (blocks.length === 0) throw new InvalidAdmissionError("blocks must not be empty");
  return blocks;
}

export function parseSubmittedReferences(value: unknown): SubmittedReference[] {
  if (!Array.isArray(value)) throw new InvalidAdmissionError("references must be an array");
  const parsed = new Map<string, SubmittedReference>();
  for (const [index, record] of value.entries()) {
    if (!isRecord(record)) {
      throw new InvalidAdmissionError(`references[${index}] has an invalid shape`);
    }
    if (record.kind === "folder") {
      const folderId = parseIdentity(record.folderId);
      if (!folderId) throw new InvalidAdmissionError(`references[${index}] has invalid identity`);
      const uri = canonicalUri(record.uri, `references[${index}].uri`);
      const key = `folder:${folderId}\0${uri}`;
      if (!parsed.has(key)) parsed.set(key, { kind: "folder", folderId: folderId as never, uri });
      continue;
    }
    if (record.kind !== "document") {
      throw new InvalidAdmissionError(`references[${index}] has an invalid shape`);
    }
    const documentId =
      typeof record.documentId === "string" ? parseRequestId(record.documentId) : null;
    if (!documentId) {
      throw new InvalidAdmissionError(`references[${index}] has invalid identity`);
    }
    const uri = canonicalUri(record.uri, `references[${index}].uri`);
    const key = `${documentId}\0${uri}`;
    if (!parsed.has(key)) {
      parsed.set(key, {
        kind: "document",
        documentId: documentId as Extract<SubmittedReference, { kind: "document" }>["documentId"],
        uri,
      });
    }
  }
  return [...parsed.values()];
}

function requalifyLinkText(text: string, kind: LinkAddressKind, from: string, to: string): string {
  const closing = (uri: string) =>
    `](${markdownLinkDestination(spellDocumentHref(null, { kind, uri }))})`;
  const old = closing(from);
  return text.startsWith("[") && text.endsWith(old)
    ? `${text.slice(0, -old.length)}${closing(to)}`
    : text;
}

function parseIdentity(value: unknown): string | null {
  return typeof value === "string" ? parseRequestId(value) : null;
}

function referenceIdentity(
  reference:
    | Pick<Extract<SubmittedReference, { kind: "document" }>, "kind" | "documentId" | "uri">
    | Pick<Extract<SubmittedReference, { kind: "folder" }>, "kind" | "folderId" | "uri">,
): string {
  return "folderId" in reference
    ? `folder:${reference.folderId}\0${reference.uri}`
    : `document:${reference.documentId}\0${reference.uri}`;
}

function validateReferenceMembership(
  blocks: readonly UserMessageBlock[],
  references: readonly SubmittedReference[],
): void {
  const submitted = new Set(references.map(referenceIdentity));
  for (const [index, block] of blocks.entries()) {
    switch (block.type) {
      case "text":
      case "skill":
      case "folded":
        continue;
      case "reference": {
        const key = referenceIdentity(block);
        if (!submitted.has(key)) {
          throw new InvalidAdmissionError(`blocks[${index}] has no submitted reference`);
        }
        break;
      }
      default:
        assertNever(block);
    }
  }
}

export function parseActivatedSkillSlugs(value: unknown): string[] {
  if (value == null) return [];
  if (!Array.isArray(value))
    throw new InvalidAdmissionError("activatedSkillSlugs must be an array");
  const seen = new Set<string>();
  const slugs: string[] = [];
  for (const [index, item] of value.entries()) {
    if (typeof item !== "string" || item.length === 0) {
      throw new InvalidAdmissionError(`activatedSkillSlugs[${index}] is invalid`);
    }
    if (seen.has(item)) continue;
    seen.add(item);
    slugs.push(item);
  }
  return slugs;
}

export function parseEditOfTurnId(value: unknown): TurnId | undefined {
  if (value == null) return undefined;
  const parsed = parseRequestId(value);
  if (!parsed) throw new InvalidAdmissionError("editOfTurnId must be a valid turn id");
  return parsed as TurnId;
}

export function canonicalAdmissionFingerprint(input: {
  actorUserId: string;
  threadId: string;
  blocks: readonly UserMessageBlock[];
  references: readonly SubmittedReference[];
  activatedSkillSlugs?: readonly string[];
  editOfTurnId?: string | null;
}): AdmissionFingerprint {
  const canonical = JSON.stringify({
    actorUserId: input.actorUserId,
    threadId: input.threadId,
    text: userMessageText(input.blocks),
    blocks: input.blocks,
    references: input.references,
    activatedSkillSlugs: [...(input.activatedSkillSlugs ?? [])].sort(),
    editOfTurnId: input.editOfTurnId ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

export function replayAdmission(
  record: AdmissionRecord,
  submissionId: string,
  fingerprint?: AdmissionFingerprint,
): UserTurnAdmissionResult {
  if (
    fingerprint !== undefined &&
    record.fingerprint !== null &&
    record.fingerprint !== fingerprint
  ) {
    throw new AdmissionConflictError();
  }
  if (record.state === "accepted") return { ...record.response, kind: "already-accepted" };
  return { kind: record.state, submissionId, code: record.code };
}

export function activatedSkillAuthorizer(
  deps: Omit<Parameters<typeof resolveThreadUserInvocableSkills>[0], "thread"> & {
    threads: Pick<ThreadRepository, "findById">;
  },
): (input: { threadId: string; slugs: readonly string[] }) => Promise<string[]> {
  return async ({ threadId, slugs }) => {
    const thread = await deps.threads.findById(threadId as ThreadId);
    if (!thread) return [];
    const available = await resolveThreadUserInvocableSkills({
      thread,
      agentCatalog: deps.agentCatalog,
      agentRevisions: deps.agentRevisions,
    });
    const allowed = new Set(available.map((skill) => skill.slug));
    return slugs.filter((slug) => allowed.has(slug));
  };
}

export function createUserTurnAdmission(deps: {
  records: AdmissionRecordPort;
  availability: ProjectContextAvailabilityPort;
  threadProject(threadId: string, actorUserId: string): Promise<string | null>;
  chatMedia: ChatMediaPort;
  topPrimaryChatId?(threadId: string): Promise<string | null>;
  authorizeActivatedSkills?(input: {
    threadId: string;
    slugs: readonly string[];
  }): Promise<readonly string[]>;
  producer: AdmissionWriterProducer;
}): UserTurnAdmission {
  return {
    async lookup(request) {
      const record = await deps.records.lookup(request.threadId, request.submissionId);
      return record
        ? replayAdmission(record, request.submissionId)
        : { kind: "not-seen", submissionId: request.submissionId };
    },
    retire: (request) => deps.records.retire(request),
    async admit(input) {
      const projectId = await deps.threadProject(input.threadId, input.actorUserId);
      if (!projectId) throw new Error(`Thread project is unavailable: ${input.threadId}`);
      const blocks = parseUserMessageBlocks(input.blocks);
      const references = parseSubmittedReferences(input.references);
      validateReferenceMembership(blocks, references);
      const activatedSkillSlugs = parseActivatedSkillSlugs(input.activatedSkillSlugs);
      const editOfTurnId = parseEditOfTurnId(input.editOfTurnId);
      const fingerprint = canonicalAdmissionFingerprint({
        ...input,
        blocks,
        references,
        activatedSkillSlugs,
        editOfTurnId,
      });
      const existing = await deps.records.lookup(input.threadId, input.submissionId);
      if (existing) return replayAdmission(existing, input.submissionId, fingerprint);

      const requestedSkillSlugs = [
        ...new Set([
          ...activatedSkillSlugs,
          ...blocks.flatMap((block) => (block.type === "skill" ? [block.slug] : [])),
        ]),
      ];
      let admittedSkillSlugs = activatedSkillSlugs;
      let allowedSkillSet: ReadonlySet<string> | null = null;
      if (requestedSkillSlugs.length > 0) {
        if (!deps.authorizeActivatedSkills) {
          if (activatedSkillSlugs.length > 0) {
            throw new Error("activated skill authorization is not configured");
          }
        } else {
          allowedSkillSet = new Set(
            await deps.authorizeActivatedSkills({
              threadId: input.threadId,
              slugs: requestedSkillSlugs,
            }),
          );
          admittedSkillSlugs = activatedSkillSlugs.filter((slug) => allowedSkillSet?.has(slug));
        }
      }

      const documentIds = [
        ...new Set([
          ...references.flatMap((reference) =>
            reference.kind === "document" ? [reference.documentId] : [],
          ),
          ...blocks.flatMap((block) =>
            block.type === "reference" && block.kind === "document" ? [block.documentId] : [],
          ),
        ]),
      ];
      const folderIds = [
        ...new Set([
          ...references.flatMap((reference) =>
            reference.kind === "folder" ? [reference.folderId] : [],
          ),
          ...blocks.flatMap((block) =>
            block.type === "reference" && block.kind === "folder" ? [block.folderId] : [],
          ),
        ]),
      ];
      const { documents: available, folders: availableFolders } = await deps.availability.placed(
        { projectId: projectId as never, documentIds, folderIds },
        { userId: input.actorUserId },
      );
      const hasChatUpload = [...available.values()].some(
        (identity) => identity.authority.kind === "chat",
      );
      const topChatId =
        hasChatUpload && deps.topPrimaryChatId ? await deps.topPrimaryChatId(input.threadId) : null;
      const admittedReferences: AuthorizedReference[] = [];
      const admittedUris = new Map<string, string>();
      const admittedImages = new Set<string>();
      for (const reference of references) {
        if (reference.kind === "folder") {
          const identity = availableFolders.get(reference.folderId);
          if (!identity) continue;
          const admittedUri = identity.entry.uri;
          admittedUris.set(referenceIdentity(reference), admittedUri);
          admittedReferences.push({ ...reference, uri: admittedUri, relationship: "reading" });
          continue;
        }
        const identity = available.get(reference.documentId);
        if (!identity) continue;
        const ownedUpload =
          identity.authority.kind === "chat" &&
          topChatId !== null &&
          identity.authority.chatId === topChatId;
        const admittedUri = identity.entry.uri;
        admittedUris.set(referenceIdentity(reference), admittedUri);
        if (
          !identity.entry.editable &&
          identity.entry.disposition === "binary" &&
          identity.entry.fileType === "image"
        ) {
          admittedImages.add(reference.documentId);
        }
        admittedReferences.push({
          ...reference,
          uri: admittedUri,
          relationship: ownedUpload ? "created" : "reading",
        });
      }
      type ResolvedBlock = Exclude<AdmittedMessageBlock, { type: "image" }>;
      const admittedBlocks = blocks.map((block): ResolvedBlock => {
        switch (block.type) {
          case "text":
          case "folded":
            return block;
          case "skill":
            return !allowedSkillSet || allowedSkillSet.has(block.slug)
              ? block
              : { type: "text", text: block.text };
          case "reference": {
            const key = referenceIdentity(block);
            const admittedUri = admittedUris.get(key);
            if (admittedUri === undefined) {
              return { ...block, unavailable: true };
            }
            if (admittedUri === block.uri) return block;
            return {
              ...block,
              uri: admittedUri,
              text: requalifyLinkText(block.text, block.kind, block.uri, admittedUri),
            };
          }
          default:
            return assertNever(block);
        }
      });
      const storedBlocks: AdmittedMessageBlock[] = [];
      const media = new Map<string, Awaited<ReturnType<ChatMediaPort["admit"]>>>();
      const unadmittedMedia = new Set<string>();
      for (const block of admittedBlocks) {
        storedBlocks.push(block);
        if (
          block.type !== "reference" ||
          block.kind !== "document" ||
          ("unavailable" in block && block.unavailable) ||
          !admittedImages.has(block.documentId)
        ) {
          continue;
        }
        if (!media.has(block.documentId))
          media.set(block.documentId, await deps.chatMedia.admit(input.threadId, block.documentId));
        const sent = media.get(block.documentId);
        if (!sent) {
          unadmittedMedia.add(block.documentId);
          storedBlocks[storedBlocks.length - 1] = { ...block, unavailable: true };
          continue;
        }
        storedBlocks.push({
          type: "image",
          documentId: block.documentId,
          uri: block.uri,
          ...sent,
        });
      }
      const liveDocumentRefs = new Set(
        storedBlocks.flatMap((block) =>
          block.type === "reference" && block.kind === "document" && !block.unavailable
            ? [block.documentId]
            : [],
        ),
      );
      const finalReferences =
        unadmittedMedia.size === 0
          ? admittedReferences
          : admittedReferences.filter(
              (ref) =>
                ref.kind !== "document" ||
                !unadmittedMedia.has(ref.documentId) ||
                liveDocumentRefs.has(ref.documentId),
            );
      const admittedText = userMessageText(storedBlocks);
      return deps.producer.enqueue({
        admission: {
          ...input,
          activatedSkillSlugs: admittedSkillSlugs,
          ...(editOfTurnId ? { editOfTurnId } : {}),
        },
        text: admittedText,
        fingerprint,
        blocks: storedBlocks,
        references: finalReferences,
      });
    },
  };
}
