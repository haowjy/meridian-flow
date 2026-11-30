import { createHash } from "node:crypto";
import { type LinkAddressKind, spellDocumentHref } from "@meridian/contracts";
import { parseContextUri } from "@meridian/contracts/context-uri";
import type {
  AcceptedAdmission,
  AdmissionFingerprint,
  AdmissionLookup,
  AdmissionLookupRequest,
  AdmittedMessageBlock,
  RetireAdmissionRequest,
  RetireAdmissionResult,
  SubmittedReference,
  UserMessageBlock,
  UserTurnAdmissionInput,
  UserTurnAdmissionResult,
} from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import type { ThreadId } from "@meridian/contracts/runtime";
import type { JsonValue } from "@meridian/contracts/threads";
import { markdownLinkDestination } from "@meridian/markup/links";
import type { ProjectContextAvailabilityPort } from "../../context/index.js";
import type { ThreadRepository } from "../../threads/ports/repositories.js";
import {
  resolveThreadUserInvocableSkills,
  unavailableActivatedSkillSlugs,
} from "../loop/available-skills.js";
import type { RunClaim } from "../loop/ports.js";
import type { ChatMediaPort } from "../ports/chat-media.js";

export class InvalidAdmissionError extends Error {
  readonly code = "invalid_message" as const;
}

const attachmentFailed = () => new InvalidAdmissionError("The upload failed.");

export class AdmissionConflictError extends Error {
  readonly code = "idempotency_conflict" as const;
}

export class ThreadWorkUnavailableAdmissionError extends Error {
  readonly code = "work_unavailable" as const;

  constructor() {
    super("Thread Work unavailable");
    this.name = "ThreadWorkUnavailableAdmissionError";
  }
}

export type AuthorizedReference = SubmittedReference & {
  relationship: "reading" | "created";
};

export interface AdmissionRecordPort {
  recoverExpiredPending(input: {
    threadId: string;
    submissionId: string;
    now: Date;
    hasLiveClaim(threadId: string): Promise<boolean>;
  }): Promise<AdmissionRecord | null>;
  lookup(threadId: string, submissionId: string): Promise<AdmissionRecord | null>;
  reserve(input: {
    threadId: string;
    submissionId: string;
    actorUserId: string;
    fingerprint: AdmissionFingerprint;
    claimExpiresAt: Date;
  }): Promise<{ kind: "reserved" } | { kind: "winner"; record: AdmissionRecord }>;
  reject(input: {
    threadId: string;
    submissionId: string;
    fingerprint: AdmissionFingerprint;
    code: string;
  }): Promise<AdmissionRecord>;
  retire(request: RetireAdmissionRequest): Promise<RetireAdmissionResult>;
}

export type AdmissionRecord =
  | { state: "pending"; fingerprint: AdmissionFingerprint; claimExpiresAt: Date | null }
  | { state: "rejected" | "retired"; fingerprint: AdmissionFingerprint | null; code: string }
  | { state: "accepted"; fingerprint: AdmissionFingerprint; response: AcceptedAdmission };

export interface AdmissionWriterProducer {
  enqueue(input: {
    admission: UserTurnAdmissionInput;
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
  const parsed = parseContextUri(value);
  if (!parsed.ok || parsed.value.path.length === 0) {
    throw new InvalidAdmissionError(`${location} must be a canonical context URI`);
  }
  if (parsed.value.normalized !== value) {
    throw new InvalidAdmissionError(`${location} must already be canonical`);
  }
  return value;
}

function userMessageText(blocks: readonly UserMessageBlock[]): string {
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

export function canonicalAdmissionFingerprint(input: {
  actorUserId: string;
  threadId: string;
  text: string;
  blocks: readonly UserMessageBlock[];
  references: readonly SubmittedReference[];
  activatedSkillSlugs?: readonly string[];
}): AdmissionFingerprint {
  const canonical = JSON.stringify({
    actorUserId: input.actorUserId,
    threadId: input.threadId,
    text: input.text,
    blocks: input.blocks,
    references: input.references,
    activatedSkillSlugs: [...(input.activatedSkillSlugs ?? [])].sort(),
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function lookupProjection(record: AdmissionRecord, submissionId: string): UserTurnAdmissionResult {
  if (record.state === "accepted") return { ...record.response, kind: "already-accepted" };
  if (record.state === "pending") return { kind: "pending", submissionId };
  return { kind: record.state, submissionId, code: record.code };
}

function assertMatchingFingerprint(record: AdmissionRecord, fingerprint: string): void {
  if (record.fingerprint !== null && record.fingerprint !== fingerprint) {
    throw new AdmissionConflictError();
  }
}

async function recoverAdmission(
  deps: {
    records: AdmissionRecordPort;
    runClaim: Pick<RunClaim, "withExclusiveThread">;
    now?: () => Date;
  },
  threadId: string,
  submissionId: string,
  record: AdmissionRecord,
): Promise<AdmissionRecord> {
  const now = deps.now?.() ?? new Date();
  if (record.state !== "pending" || !record.claimExpiresAt || record.claimExpiresAt > now)
    return record;
  const recovered = await deps.runClaim.withExclusiveThread(threadId as never, () =>
    deps.records.recoverExpiredPending({
      threadId,
      submissionId,
      now,
      async hasLiveClaim() {
        return false;
      },
    }),
  );
  const refreshed = recovered ?? (await deps.records.lookup(threadId, submissionId));
  if (!refreshed) throw new Error("Admission record disappeared during recovery");
  return refreshed;
}

export function activatedSkillAuthorizer(
  deps: Omit<Parameters<typeof resolveThreadUserInvocableSkills>[0], "thread"> & {
    threads: Pick<ThreadRepository, "findById">;
  },
): (input: { threadId: string; slugs: readonly string[] }) => Promise<void> {
  return async ({ threadId, slugs }) => {
    const thread = await deps.threads.findById(threadId as ThreadId);
    if (!thread) throw new InvalidAdmissionError("thread is unavailable");
    const available = await resolveThreadUserInvocableSkills({
      thread,
      agentCatalog: deps.agentCatalog,
      agentRevisions: deps.agentRevisions,
    });
    const missing = unavailableActivatedSkillSlugs(available, slugs);
    if (missing[0]) throw new InvalidAdmissionError(`Skill "${missing[0]}" is not available`);
  };
}

export function createUserTurnAdmission(deps: {
  records: AdmissionRecordPort;
  runClaim: Pick<RunClaim, "withExclusiveThread">;
  availability: ProjectContextAvailabilityPort;
  threadProject(threadId: string): Promise<string | null>;
  chatMedia: ChatMediaPort;
  verifyChatUpload?(
    reference: Extract<SubmittedReference, { kind: "document" }> & { intakeId: string },
    threadId: string,
  ): Promise<boolean>;
  authorizeActivatedSkills?(input: { threadId: string; slugs: readonly string[] }): Promise<void>;
  producer: AdmissionWriterProducer;
  now?: () => Date;
}): UserTurnAdmission {
  const recover = (
    threadId: string,
    submissionId: string,
    record: AdmissionRecord,
  ): Promise<AdmissionRecord> => recoverAdmission(deps, threadId, submissionId, record);
  return {
    async lookup(request) {
      const record = await deps.records.lookup(request.threadId, request.submissionId);
      if (!record) return { kind: "not-seen", submissionId: request.submissionId };
      return lookupProjection(
        await recover(request.threadId, request.submissionId, record),
        request.submissionId,
      );
    },
    async retire(request) {
      const record = await deps.records.lookup(request.threadId, request.submissionId);
      if (record) await recover(request.threadId, request.submissionId, record);
      return deps.records.retire(request);
    },
    async admit(input) {
      const blocks = parseUserMessageBlocks(input.blocks);
      const references = parseSubmittedReferences(input.references);
      validateReferenceMembership(blocks, references);
      const activatedSkillSlugs = parseActivatedSkillSlugs(input.activatedSkillSlugs);
      const fingerprint = canonicalAdmissionFingerprint({
        ...input,
        text: userMessageText(blocks),
        blocks,
        references,
        activatedSkillSlugs,
      });
      const existing = await deps.records.lookup(input.threadId, input.submissionId);
      if (existing) {
        assertMatchingFingerprint(existing, fingerprint);
        return lookupProjection(
          await recover(input.threadId, input.submissionId, existing),
          input.submissionId,
        );
      }

      if (activatedSkillSlugs.length > 0) {
        if (!deps.authorizeActivatedSkills) {
          throw new Error("activated skill authorization is not configured");
        }
        await deps.authorizeActivatedSkills({
          threadId: input.threadId,
          slugs: activatedSkillSlugs,
        });
      }

      const media = new Map<string, Awaited<ReturnType<ChatMediaPort["admit"]>>>();
      for (const block of blocks)
        if (block.type === "image" && !media.has(block.documentId))
          media.set(block.documentId, await deps.chatMedia.admit(input.threadId, block.documentId));

      const now = deps.now?.() ?? new Date();
      const reservation = await deps.records.reserve({
        threadId: input.threadId,
        submissionId: input.submissionId,
        actorUserId: input.actorUserId,
        fingerprint,
        claimExpiresAt: new Date(now.getTime() + 5 * 60_000),
      });
      if (reservation.kind === "winner") {
        assertMatchingFingerprint(reservation.record, fingerprint);
        return lookupProjection(
          await recover(input.threadId, input.submissionId, reservation.record),
          input.submissionId,
        );
      }

      const projectId = await deps.threadProject(input.threadId);
      if (!projectId) throw new Error(`Thread project is unavailable: ${input.threadId}`);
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
      const admittedBlocks = blocks.flatMap((block): UserMessageBlock[] => {
        if (block.type === "text" || block.type === "skill") return [block];
        const admittedUri = admittedUris.get(referenceIdentity(block));
        if (admittedUri === undefined) {
          if (block.type === "image") throw attachmentFailed();
          return block.type === "reference" ? [{ type: "text", text: block.text }] : [];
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
      for (const block of admittedBlocks) {
        if (block.type !== "image") {
          storedBlocks.push(block);
          continue;
        }
        const sent = media.get(block.documentId);
        if (!sent) throw attachmentFailed();
        storedBlocks.push({ ...block, ...sent });
      }
      const admittedText = userMessageText(admittedBlocks);
      try {
        return await deps.producer.enqueue({
          admission: { ...input, text: admittedText, activatedSkillSlugs },
          fingerprint,
          blocks: storedBlocks,
          references: admittedReferences,
        });
      } catch (error) {
        if (!(error instanceof ThreadWorkUnavailableAdmissionError)) throw error;
        const rejected = await deps.records.reject({
          threadId: input.threadId,
          submissionId: input.submissionId,
          fingerprint,
          code: error.code,
        });
        return lookupProjection(rejected, input.submissionId);
      }
    },
  };
}
