import { createHash } from "node:crypto";
import { type LinkAddressKind, spellDocumentHref } from "@meridian/contracts";
import { isAddressRoot, parseToolAddress } from "@meridian/contracts/address";
import {
  type AcceptedAdmission,
  type AdmissionFingerprint,
  type AdmissionLookup,
  type AdmissionLookupRequest,
  type AdmittedMessageBlock,
  type RetireAdmissionRequest,
  type RetireAdmissionResult,
  referenceLabelText,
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
import { resolveThreadUserInvocableSkills } from "../loop/available-skills.js";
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

function userMessageText(blocks: readonly (UserMessageBlock | AdmittedMessageBlock)[]): string {
  return blocks.map((block) => (block.type === "image" ? "" : block.text)).join("");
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
    if (candidate.type === "image") {
      const documentId =
        typeof candidate.documentId === "string" ? parseRequestId(candidate.documentId) : null;
      if (!documentId) throw new InvalidAdmissionError(`blocks[${index}] has invalid documentId`);
      blocks.push({
        type: "image",
        documentId: documentId as Extract<UserMessageBlock, { type: "image" }>["documentId"],
        uri: canonicalUri(candidate.uri, `blocks[${index}].uri`),
      } as UserMessageBlock);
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
    const purpose = record.purpose;
    if (record.kind !== "document" || (purpose !== "reference" && purpose !== "upload")) {
      throw new InvalidAdmissionError(`references[${index}] has an invalid shape`);
    }
    const documentId =
      typeof record.documentId === "string" ? parseRequestId(record.documentId) : null;
    if (
      !documentId ||
      (purpose === "upload" && (typeof record.intakeId !== "string" || !record.intakeId))
    ) {
      throw new InvalidAdmissionError(`references[${index}] has invalid identity`);
    }
    const uri = canonicalUri(record.uri, `references[${index}].uri`);
    const key = `${documentId}\0${uri}`;
    const reference: SubmittedReference = {
      kind: "document",
      documentId: documentId as Extract<SubmittedReference, { kind: "document" }>["documentId"],
      uri,
      purpose,
      ...(purpose === "upload" ? { intakeId: record.intakeId as string } : {}),
    };
    const earlier = parsed.get(key);
    if (earlier && (earlier.kind !== "document" || earlier.purpose !== purpose)) {
      throw new InvalidAdmissionError("one document is referenced as both reference and upload");
    }
    if (!earlier) parsed.set(key, reference);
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
    | Pick<Extract<SubmittedReference, { kind: "folder" }>, "kind" | "folderId" | "uri">
    | Extract<UserMessageBlock, { type: "image" }>,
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
    if (block.type === "text" || block.type === "skill") continue;
    const key = referenceIdentity(block);
    if (!submitted.has(key)) {
      throw new InvalidAdmissionError(`blocks[${index}] has no submitted reference`);
    }
    if (block.type === "image") {
      const previous = blocks[index - 1];
      if (
        previous?.type !== "reference" ||
        previous.kind !== "document" ||
        referenceIdentity(previous) !== key
      ) {
        throw new InvalidAdmissionError(`blocks[${index}] is not paired with its occurrence`);
      }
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
  verifyChatUpload?(
    reference: Extract<SubmittedReference, { kind: "document" }> & { intakeId: string },
    threadId: string,
  ): Promise<boolean>;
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
          ...blocks
            .filter(
              (
                block,
              ): block is Extract<UserMessageBlock, { kind: "document" } | { type: "image" }> =>
                block.type === "image" || (block.type === "reference" && block.kind === "document"),
            )
            .map((block) => block.documentId),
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
      const admittedReferences: AuthorizedReference[] = [];
      const admittedUris = new Map<string, string>();
      for (const reference of references) {
        if (reference.kind === "folder") {
          const identity = availableFolders.get(reference.folderId);
          if (!identity || identity.entry.uri !== reference.uri) continue;
          admittedUris.set(referenceIdentity(reference), reference.uri);
          admittedReferences.push({ ...reference, relationship: "reading" });
          continue;
        }
        const identity = available.get(reference.documentId);
        if (!identity) continue;
        const chatUpload = reference.purpose === "upload";
        if (!chatUpload && identity.entry.uri !== reference.uri) continue;
        if (
          chatUpload &&
          deps.verifyChatUpload &&
          !(await deps.verifyChatUpload(
            reference as Extract<SubmittedReference, { kind: "document" }> & {
              intakeId: string;
            },
            input.threadId,
          ))
        ) {
          continue;
        }
        const admittedUri = chatUpload ? identity.entry.uri : reference.uri;
        admittedUris.set(referenceIdentity(reference), admittedUri);
        admittedReferences.push({
          ...reference,
          uri: admittedUri,
          relationship: chatUpload ? "created" : "reading",
        });
      }
      type ResolvedBlock =
        | UserMessageBlock
        | (Extract<UserMessageBlock, { kind: "document" }> & { unavailable?: true });
      const admittedBlocks = blocks.flatMap((block, index): ResolvedBlock[] => {
        if (block.type === "text") return [block];
        if (block.type === "skill") {
          return !allowedSkillSet || allowedSkillSet.has(block.slug)
            ? [block]
            : [{ type: "text", text: block.text }];
        }
        const key = referenceIdentity(block);
        const admittedUri = admittedUris.get(key);
        if (admittedUri === undefined) {
          if (block.type !== "reference") return [];
          const next = blocks[index + 1];
          const pairedWithImage =
            block.kind === "document" && next?.type === "image" && referenceIdentity(next) === key;
          return pairedWithImage
            ? [{ ...block, unavailable: true }]
            : [{ type: "text", text: referenceLabelText(block.text) }];
        }
        if (admittedUri === block.uri) return [block];
        return [
          block.type === "reference"
            ? {
                ...block,
                uri: admittedUri,
                text: requalifyLinkText(block.text, block.kind, block.uri, admittedUri),
              }
            : { ...block, uri: admittedUri },
        ];
      });
      const storedBlocks: AdmittedMessageBlock[] = [];
      const media = new Map<string, Awaited<ReturnType<ChatMediaPort["admit"]>>>();
      const unadmittedMedia = new Set<string>();
      for (const block of admittedBlocks) {
        if (block.type !== "image") {
          storedBlocks.push(block);
          continue;
        }
        if (!media.has(block.documentId))
          media.set(block.documentId, await deps.chatMedia.admit(input.threadId, block.documentId));
        const sent = media.get(block.documentId);
        if (!sent) {
          unadmittedMedia.add(block.documentId);
          const previous = storedBlocks.at(-1);
          if (
            previous?.type === "reference" &&
            previous.kind === "document" &&
            previous.documentId === block.documentId &&
            previous.uri === block.uri
          ) {
            storedBlocks[storedBlocks.length - 1] = { ...previous, unavailable: true };
          }
          continue;
        }
        storedBlocks.push({ ...block, ...sent });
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
