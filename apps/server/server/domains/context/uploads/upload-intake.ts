import { validateContextEntryName } from "@meridian/contracts/context-entry-validation";
import type {
  Filetype,
  ProjectContextTreeScheme,
  StartUploadInput,
  UploadIntakeError,
  UploadIntakeResult,
  UploadIntakeStatus,
  UploadOwner,
  UploadStart,
} from "@meridian/contracts/protocol";
import {
  ASSETS_FOLDER,
  classifyFiletype,
  entrySegment,
  idHex,
  MAX_UPLOAD_BYTES,
  renderFilename,
  type SourceOwnerHandle,
  splitExtension,
  UPLOAD_STALE_MS,
} from "@meridian/contracts/protocol";
import type { BlobRef } from "@meridian/project-tree";
import {
  CONVERSION_LIMITS,
  classifyUpload,
  convertDocx,
  convertEpub,
  type DocxComment,
  type ExtractedImage,
  ingestStoredObject,
  intakeFilename,
  normalizeFilename,
  normalizeMime,
  saveImagePreview,
} from "../../file-intake/index.js";
import { type EventSink, emitEvent } from "../../observability/index.js";
import {
  incomingObjectKey,
  type ObjectRelease,
  type ObjectStorePort,
} from "../../storage/index.js";
import { projectBrowseContextUri } from "../browse-layer-scheme.js";
import type { ContextPort } from "../ports/context-port.js";
import {
  formatDocxChatMarkdown,
  formatDocxCommentsMarkdown,
  rewriteImageLinks,
  siblingDocumentId,
  siblingIntakeId,
} from "./converted-siblings.js";

export interface UploadSourceDestination {
  scheme: ProjectContextTreeScheme;
  authority: SourceOwnerHandle;
  port: ContextPort;
}

const ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;
// A live sender refreshes updatedAt every 10s while uploading; an open intake untouched past this
// window is treated as inactive/expired for peer status checks, while its row stays 24h for Retry/sweep.
const SWEEP_BATCH = 50;

type StartUploadOutcome =
  | { ok: true; value: UploadStart }
  | { ok: false; error: UploadIntakeError };

export type UploadIntakeOutcome =
  | { ok: true; value: UploadIntakeResult }
  | { ok: false; error: UploadIntakeError };

export interface UploadReservation {
  projectId: string;
  intakeId: string;
  actorUserId: string;
  documentId: string;
  filename: string;
  /** Unsigned browser MIME hint for extensionless text; the signed PUT carries application/octet-stream. */
  mimeType: string;
  /** The length the writer declared; the signed PUT carries exactly this. */
  sizeBytes: number;
  objectKey: string;
  state: "reserved" | "object_stored" | "finalized";
  fileType: Filetype | null;
  finalPath: string | null;
  canonicalUri: string | null;
  updatedAt: Date;
  owner: { kind: "chat"; chatId: string; chatRef: string | null } | { kind: "source" };
}

export type ClaimedUpload = UploadReservation & { fileType: Filetype };

export type PlacedUpload = ClaimedUpload & { finalPath: string };

export function claimedOf(reservation: UploadReservation): ClaimedUpload {
  const { fileType } = reservation;
  if (!fileType)
    throw new Error(`Upload ${reservation.intakeId} has no type yet (${reservation.state})`);
  return { ...reservation, fileType };
}

export function placedOf(claimed: ClaimedUpload, finalPath = claimed.finalPath): PlacedUpload {
  if (!finalPath) throw new Error(`Upload ${claimed.intakeId} has no name yet`);
  return { ...claimed, finalPath };
}

function uriOf(placed: PlacedUpload, source?: UploadSourceDestination): string {
  if (placed.owner.kind === "source") {
    if (!source) throw new Error("A source upload needs its destination");
    return projectBrowseContextUri(source.scheme, placed.finalPath, source.authority);
  }
  if (!placed.canonicalUri) throw new Error(`Upload ${placed.intakeId} has no address yet`);
  return placed.canonicalUri;
}

export type ReserveUploadResult =
  | { kind: "reserved" | "existing"; reservation: UploadReservation }
  | { kind: "conflict" }
  | { kind: "owner_unavailable" };

export type ClaimUploadResult =
  | { kind: "claimed" | "existing"; reservation: UploadReservation }
  | { kind: "gone" };

/** SQL lifecycle owner. Transactions must join the process ambient DB transaction. */
export interface UploadIntakeRepository {
  reserve(input: {
    intakeId: string;
    actorUserId: string;
    owner: UploadOwner;
    filename: string;
    mimeType: string;
    sizeBytes: number;
  }): Promise<ReserveUploadResult>;
  readOwned(
    owner: UploadOwner,
    intakeId: string,
    actorUserId: string,
  ): Promise<UploadReservation | null>;
  readByProject(
    projectId: string,
    intakeId: string,
    viewerUserId?: string,
  ): Promise<UploadReservation | null>;
  readManyByProject(projectId: string, intakeIds: readonly string[]): Promise<UploadReservation[]>;
  touch(projectId: string, intakeId: string, actorUserId: string): Promise<boolean>;
  claim(input: {
    projectId: string;
    intakeId: string;
    fileType: Filetype;
  }): Promise<ClaimUploadResult>;
  transaction<T>(operation: () => Promise<T>, projectId: string): Promise<T>;
  readForFinalize(projectId: string, intakeId: string): Promise<UploadReservation>;
  chatPathTaken(projectId: string, chatId: string, path: string): Promise<boolean>;
  finalize(projectId: string, intakeId: string, finalPath: string): Promise<PlacedUpload>;
  insertFinalizedChatSibling(input: {
    projectId: string;
    chatId: string;
    actorUserId: string;
    intakeId: string;
    documentId: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    objectKey: string;
    fileType: Filetype;
    finalPath: string;
  }): Promise<PlacedUpload | null>;
  listAbandoned(
    cutoff: Date,
    limit: number,
  ): Promise<{ projectId: string; intakeId: string; documentId: string; objectKey: string }[]>;
  dropAbandoned(projectId: string, intakeId: string, cutoff: Date): Promise<boolean>;
}

export interface UploadContentPort {
  persist(input: {
    reservation: PlacedUpload;
    text: string;
    actorUserId: string;
    mimeType: string;
    sizeBytes: number;
    blob: BlobRef | null;
    source?: UploadSourceDestination;
  }): Promise<{ ok: true; finalPath: string } | { ok: false }>;
}

export interface UploadIntake {
  start(
    input: StartUploadInput & {
      actorUserId: string;
      owner: UploadOwner;
      source?: UploadSourceDestination;
    },
  ): Promise<StartUploadOutcome>;
  finish(input: {
    intakeId: string;
    actorUserId: string;
    owner: UploadOwner;
    source?: UploadSourceDestination;
  }): Promise<UploadIntakeOutcome>;
  status(input: {
    projectId: string;
    intakeId: string;
    userId?: string;
    now?: Date;
  }): Promise<UploadIntakeStatus>;
  statuses(input: {
    projectId: string;
    intakeIds: readonly string[];
    now?: Date;
  }): Promise<ReadonlyMap<string, UploadIntakeStatus>>;
  heartbeat(input: { projectId: string; intakeId: string; actorUserId: string }): Promise<boolean>;
  sweepAbandoned(now?: Date): Promise<number>;
}

const resultOf = (
  reservation: ClaimedUpload,
  source?: UploadSourceDestination,
): UploadIntakeResult => {
  const placed = placedOf(reservation);
  return {
    documentId: placed.documentId,
    uri: uriOf(placed, source),
    fileType: placed.fileType,
  };
};

function uploadName(
  upload: Pick<UploadReservation, "filename" | "mimeType">,
  fileType: Filetype,
  keptAsFile: boolean,
) {
  const { filename, mimeType } = upload;
  const named = keptAsFile
    ? { ok: true as const, value: { ...splitExtension(filename), filetype: "binary" as const } }
    : intakeFilename(filename, fileType, mimeType);
  return named.ok && classifyFiletype(fileType).kind !== "tracked" && named.value.extension === ""
    ? { ok: true as const, value: { ...named.value, ...splitExtension(named.value.name) } }
    : named;
}

function statusOf(reservation: UploadReservation | null, now: Date): UploadIntakeStatus {
  if (!reservation) return { state: "missing" };
  if (reservation.state === "finalized") {
    return { state: "finalized", documentId: reservation.documentId };
  }
  if (reservation.updatedAt.getTime() < now.getTime() - UPLOAD_STALE_MS) {
    return { state: "expired" };
  }
  return { state: "uploading" };
}

class FinishFault extends Error {}

const invalidFilename = {
  ok: false,
  error: { code: "invalid_filename", reason: "name/empty" },
} as const;

export function createUploadIntake(deps: {
  repository: UploadIntakeRepository;
  content: UploadContentPort;
  objectStore: ObjectStorePort;
  release: ObjectRelease;
  eventSink: EventSink;
}): UploadIntake {
  const conflict = { ok: false, error: { code: "idempotency_conflict" } } as const;
  const storageFailed = { ok: false, error: { code: "storage_failed" } } as const;

  const releaseAll = (reservation: UploadReservation) =>
    deps.release.keys([
      incomingObjectKey(reservation.projectId, reservation.documentId),
      reservation.objectKey,
    ]);

  return {
    async start(raw) {
      const filename = normalizeFilename(raw.filename);
      const validation = validateContextEntryName(filename);
      if (!validation.ok) {
        return {
          ok: false,
          error: {
            code: "invalid_filename",
            reason: validation.reason,
          },
        };
      }
      if (raw.sizeBytes > MAX_UPLOAD_BYTES)
        return { ok: false, error: { code: "too_large", limitBytes: MAX_UPLOAD_BYTES } };
      const { owner, source } = raw;
      if ((owner.kind === "source") !== Boolean(source))
        throw new Error("A source upload needs its destination, and a chat upload has none");
      const mimeType = normalizeMime(raw.mimeType);
      const { fileType } = await classifyUpload({ filename, mimeType, bytes: new Uint8Array() });
      const named = uploadName({ filename, mimeType }, fileType, false);
      if (!named.ok) return invalidFilename;
      const reserved = await deps.repository.reserve({
        intakeId: raw.intakeId,
        actorUserId: raw.actorUserId,
        owner,
        filename,
        mimeType,
        sizeBytes: raw.sizeBytes,
      });
      if (reserved.kind === "conflict") return conflict;
      if (reserved.kind === "owner_unavailable")
        return { ok: false, error: { code: "owner_unavailable" } };
      const { reservation } = reserved;
      const { documentId } = reservation;
      const name = renderFilename(named.value.name, named.value.extension);
      switch (reservation.state) {
        case "finalized": {
          const placed = placedOf(claimedOf(reservation));
          return {
            ok: true,
            value: {
              state: "finalized",
              name: placed.finalPath.split("/").pop() ?? placed.finalPath,
              result: resultOf(placed, source),
            },
          };
        }
        case "object_stored":
          return {
            ok: true,
            value: { state: "stored", name, documentId },
          };
        case "reserved": {
          const put = await deps.objectStore.signPut(
            incomingObjectKey(reservation.projectId, documentId),
            { sizeBytes: reservation.sizeBytes },
          );
          if (!put.ok) return storageFailed;
          return {
            ok: true,
            value: {
              state: "reserved",
              name,
              documentId,
              put: put.value,
            },
          };
        }
      }
    },

    async finish(raw) {
      const { owner, source } = raw;
      if ((owner.kind === "source") !== Boolean(source))
        throw new Error("A source upload needs its destination, and a chat upload has none");
      const { projectId } = owner;
      const read = () => deps.repository.readOwned(owner, raw.intakeId, raw.actorUserId);
      const finalized = (reservation: UploadReservation) => ({
        ok: true as const,
        value: resultOf(claimedOf(reservation), source),
      });
      let current = await read();
      if (!current) return conflict;
      if (current.state === "finalized") return finalized(current);

      const incomingKey = incomingObjectKey(projectId, current.documentId);
      const runIngest = (reservation: UploadReservation) =>
        ingestStoredObject({
          objectStore: deps.objectStore,
          ...(reservation.state === "reserved" ? { incomingKey } : {}),
          finalKey: reservation.objectKey,
          filename: reservation.filename,
          sizeBytes: reservation.sizeBytes,
          declaredMimeType: reservation.mimeType,
          onPreviewFailure: (reason) =>
            emitEvent(deps.eventSink, {
              level: "warn",
              source: "context.upload-intake",
              name: "image_preview.failed",
              payload: { documentId: reservation.documentId, reason },
            }),
        });

      let ingested = await runIngest(current);
      if (!ingested.ok && ingested.error === "not_found") {
        // Another finish may have moved the intake on and removed the incoming object.
        current = await read();
        if (!current) return conflict;
        if (current.state === "finalized") return finalized(current);
        if (current.state === "reserved") return { ok: false, error: { code: "not_uploaded" } };
        ingested = await runIngest(current);
      }
      if (!ingested.ok) {
        if (ingested.error === "size_mismatch") {
          await releaseAll(current);
          return { ok: false, error: { code: "size_mismatch" } };
        }
        const after = ingested.error === "not_found" ? await read() : current;
        return after ? storageFailed : conflict;
      }

      const {
        fileType,
        mimeType,
        sizeBytes,
        storageUrl,
        keptAsFile,
        text,
        hasPreview,
        imageDimensions,
        previewDimensions,
      } = ingested.value;
      const parsed = uploadName({ filename: current.filename, mimeType }, fileType, keptAsFile);
      if (!parsed.ok) {
        await releaseAll(current);
        return invalidFilename;
      }

      let claimed: ClaimedUpload;
      if (current.state === "reserved") {
        const claim = await deps.repository.claim({ projectId, intakeId: raw.intakeId, fileType });
        if (claim.kind === "gone") {
          await releaseAll(current);
          return conflict;
        }
        if (claim.reservation.state === "finalized") return finalized(claim.reservation);
        claimed = claimedOf(claim.reservation);
      } else {
        claimed = claimedOf(current);
      }

      const tracked = classifyFiletype(claimed.fileType).kind === "tracked";
      if (tracked && sizeBytes > 0 && text === null) return storageFailed;
      const blob: BlobRef | null = tracked
        ? null
        : {
            storageKey: storageUrl,
            mime: mimeType,
            size: sizeBytes,
            ...(hasPreview ? { hasPreview: true } : {}),
            ...(imageDimensions ? { imageDimensions } : {}),
            ...(hasPreview && previewDimensions ? { previewDimensions } : {}),
          };

      type PreparedSiblingImage = {
        name: string;
        intakeId: string;
        documentId: string;
        objectKey: string;
        fileType: Filetype;
        mimeType: string;
        sizeBytes: number;
        blob: BlobRef;
      };
      type PreparedChatConversion = {
        kind: "docx" | "epub";
        markdown: string;
        hasTrackedChanges: boolean;
        comments: readonly DocxComment[];
        images: PreparedSiblingImage[];
      };

      let preparedConversion: PreparedChatConversion | null = null;
      const uploadedSiblingKeys: string[] = [];
      const isChatDocx = claimed.owner.kind === "chat" && claimed.fileType === "docx";
      const isChatEpub =
        claimed.owner.kind === "chat" &&
        (mimeType === "application/epub+zip" || /\.epub$/i.test(claimed.filename));
      if (isChatDocx || isChatEpub) {
        const kind = isChatDocx ? ("docx" as const) : ("epub" as const);
        const failEvent = isChatDocx ? "docx_conversion.failed" : "epub_conversion.failed";
        try {
          const original = await deps.objectStore.get(claimed.objectKey, {
            maxBytes: CONVERSION_LIMITS.originalBytes,
          });
          if (!original.ok) {
            emitEvent(deps.eventSink, {
              level: "warn",
              source: "context.upload-intake",
              name: failEvent,
              payload: {
                documentId: claimed.documentId,
                intakeId: claimed.intakeId,
                reason: original.error.code,
              },
            });
          } else {
            let markdown: string;
            let hasTrackedChanges = false;
            let comments: readonly DocxComment[] = [];
            let extractedImages: readonly ExtractedImage[];
            if (isChatDocx) {
              const converted = await convertDocx(original.value.bytes, {
                imageFolder: "",
                imagePrefix: `${parsed.value.name}-`,
              });
              markdown = converted.markdownAccepted;
              hasTrackedChanges = converted.hasTrackedChanges;
              comments = converted.comments;
              extractedImages = converted.images;
            } else {
              const converted = await convertEpub(original.value.bytes, {
                imageFolder: "",
                imagePrefix: `${parsed.value.name}-`,
                fallbackTitle: parsed.value.name,
              });
              markdown = converted.combinedMarkdown;
              extractedImages = converted.images;
            }
            const preparedImages: PreparedSiblingImage[] = [];
            let imageStoreFailed = false;
            for (const [index, image] of extractedImages.entries()) {
              const imgDocumentId = siblingDocumentId(claimed.documentId, { image: index + 1 });
              const imgIntakeId = siblingIntakeId(claimed.intakeId, { image: index + 1 });
              const imgObjectKey = `uploads/${projectId}/${imgDocumentId}`;
              const classified = await classifyUpload({
                filename: image.name,
                mimeType: image.mimeType,
                bytes: image.bytes,
              });
              const stored = await deps.objectStore.put(
                imgObjectKey,
                image.bytes,
                classified.mimeType,
              );
              if (!stored.ok) {
                imageStoreFailed = true;
                emitEvent(deps.eventSink, {
                  level: "warn",
                  source: "context.upload-intake",
                  name: failEvent,
                  payload: {
                    documentId: claimed.documentId,
                    intakeId: claimed.intakeId,
                    reason: `image_store_${stored.error.code}`,
                  },
                });
                break;
              }
              uploadedSiblingKeys.push(imgObjectKey);
              const preview =
                classified.fileType === "image"
                  ? await saveImagePreview({
                      objectStore: deps.objectStore,
                      storageUrl: stored.value.storageUrl,
                      bytes: image.bytes,
                      onFailure: (reason) =>
                        emitEvent(deps.eventSink, {
                          level: "warn",
                          source: "context.upload-intake",
                          name: "image_preview.failed",
                          payload: { documentId: imgDocumentId, reason },
                        }),
                    })
                  : null;
              preparedImages.push({
                name: image.name,
                intakeId: imgIntakeId,
                documentId: imgDocumentId,
                objectKey: imgObjectKey,
                fileType: classified.fileType,
                mimeType: classified.mimeType,
                sizeBytes: image.bytes.byteLength,
                blob: {
                  storageKey: stored.value.storageUrl,
                  mime: classified.mimeType,
                  size: image.bytes.byteLength,
                  ...(preview?.hasPreview ? { hasPreview: true } : {}),
                  ...(preview?.dimensions ? { imageDimensions: preview.dimensions } : {}),
                  ...(preview?.hasPreview && preview.previewDimensions
                    ? { previewDimensions: preview.previewDimensions }
                    : {}),
                },
              });
            }
            if (imageStoreFailed) {
              if (uploadedSiblingKeys.length > 0) {
                await deps.release.keys(uploadedSiblingKeys.splice(0));
              }
            } else {
              preparedConversion = {
                kind,
                markdown,
                hasTrackedChanges,
                comments,
                images: preparedImages,
              };
            }
          }
        } catch (error) {
          if (uploadedSiblingKeys.length > 0) {
            await deps.release.keys(uploadedSiblingKeys.splice(0));
          }
          emitEvent(deps.eventSink, {
            level: "warn",
            source: "context.upload-intake",
            name: failEvent,
            payload: {
              documentId: claimed.documentId,
              intakeId: claimed.intakeId,
              reason: error instanceof Error ? error.message : "conversion_failed",
            },
          });
        }
      }

      const allocateChatPath = async (chatId: string, desired: string, documentId: string) => {
        const taken = (path: string) => deps.repository.chatPathTaken(projectId, chatId, path);
        const id = idHex(documentId);
        let path = desired;
        for (let width = 4; await taken(path); width += 1)
          path = entrySegment(
            desired,
            width <= id.length ? id.slice(0, width) : id + width.toString(16),
          );
        return path;
      };

      const place = async (placed: PlacedUpload) => {
        return deps.repository.transaction(async () => {
          const current = await deps.repository.readForFinalize(projectId, raw.intakeId);
          if (current.state === "finalized")
            return { kind: "finalized" as const, reservation: placedOf(claimedOf(current)) };
          // The project write key serializes allocation; a committed attachment never changes name.
          const chat = placed.owner.kind === "chat" ? placed.owner : null;
          const chatPlacement = chat
            ? await deps.repository.finalize(
                projectId,
                raw.intakeId,
                await allocateChatPath(chat.chatId, placed.finalPath, placed.documentId),
              )
            : null;
          const persisted = await deps.content.persist({
            reservation: chatPlacement ?? placed,
            text: text ?? "",
            actorUserId: raw.actorUserId,
            mimeType,
            sizeBytes,
            blob,
            ...(source ? { source } : {}),
          });
          if (!persisted.ok) throw new FinishFault("upload persistence failed");

          if (chat && chatPlacement && preparedConversion) {
            const imageRenames = new Map<string, string>();
            for (const image of preparedConversion.images) {
              const allocatedPath = await allocateChatPath(
                chat.chatId,
                image.name,
                image.documentId,
              );
              if (allocatedPath !== image.name) imageRenames.set(image.name, allocatedPath);
              const imgSibling = await deps.repository.insertFinalizedChatSibling({
                projectId,
                chatId: chat.chatId,
                actorUserId: raw.actorUserId,
                intakeId: image.intakeId,
                documentId: image.documentId,
                filename: image.name,
                mimeType: image.mimeType,
                sizeBytes: image.sizeBytes,
                objectKey: image.objectKey,
                fileType: image.fileType,
                finalPath: allocatedPath,
              });
              if (imgSibling) {
                const persistedImg = await deps.content.persist({
                  reservation: imgSibling,
                  text: "",
                  actorUserId: raw.actorUserId,
                  mimeType: image.mimeType,
                  sizeBytes: image.sizeBytes,
                  blob: image.blob,
                });
                if (!persistedImg.ok)
                  throw new FinishFault(
                    `${preparedConversion.kind} image sibling persistence failed`,
                  );
              }
            }

            const primaryStem = splitExtension(chatPlacement.finalPath).name || parsed.value.name;
            const mdText =
              preparedConversion.kind === "docx"
                ? formatDocxChatMarkdown({
                    primaryFilename: chatPlacement.finalPath,
                    markdownAccepted: preparedConversion.markdown,
                    hasTrackedChanges: preparedConversion.hasTrackedChanges,
                    imageRenames,
                  })
                : rewriteImageLinks(preparedConversion.markdown, imageRenames);
            const mdSizeBytes = Buffer.byteLength(mdText, "utf8");
            const mdDocumentId = siblingDocumentId(claimed.documentId, "md");
            const mdFilename = `${primaryStem}.md`;
            const mdPath = await allocateChatPath(chat.chatId, mdFilename, mdDocumentId);
            const mdSibling = await deps.repository.insertFinalizedChatSibling({
              projectId,
              chatId: chat.chatId,
              actorUserId: raw.actorUserId,
              intakeId: siblingIntakeId(claimed.intakeId, "md"),
              documentId: mdDocumentId,
              filename: mdFilename,
              mimeType: "text/markdown",
              sizeBytes: mdSizeBytes,
              objectKey: `uploads/${projectId}/${mdDocumentId}`,
              fileType: "markdown",
              finalPath: mdPath,
            });
            if (mdSibling) {
              const persistedMd = await deps.content.persist({
                reservation: mdSibling,
                text: mdText,
                actorUserId: raw.actorUserId,
                mimeType: "text/markdown",
                sizeBytes: mdSizeBytes,
                blob: null,
              });
              if (!persistedMd.ok)
                throw new FinishFault(
                  `${preparedConversion.kind} markdown sibling persistence failed`,
                );
            }

            if (preparedConversion.comments.length > 0) {
              const commentsText = formatDocxCommentsMarkdown(
                chatPlacement.finalPath,
                preparedConversion.comments,
              );
              const commentsSizeBytes = Buffer.byteLength(commentsText, "utf8");
              const commentsDocumentId = siblingDocumentId(claimed.documentId, "comments");
              const commentsFilename = `${primaryStem} comments.md`;
              const commentsPath = await allocateChatPath(
                chat.chatId,
                commentsFilename,
                commentsDocumentId,
              );
              const commentsSibling = await deps.repository.insertFinalizedChatSibling({
                projectId,
                chatId: chat.chatId,
                actorUserId: raw.actorUserId,
                intakeId: siblingIntakeId(claimed.intakeId, "comments"),
                documentId: commentsDocumentId,
                filename: commentsFilename,
                mimeType: "text/markdown",
                sizeBytes: commentsSizeBytes,
                objectKey: `uploads/${projectId}/${commentsDocumentId}`,
                fileType: "markdown",
                finalPath: commentsPath,
              });
              if (commentsSibling) {
                const persistedComments = await deps.content.persist({
                  reservation: commentsSibling,
                  text: commentsText,
                  actorUserId: raw.actorUserId,
                  mimeType: "text/markdown",
                  sizeBytes: commentsSizeBytes,
                  blob: null,
                });
                if (!persistedComments.ok)
                  throw new FinishFault("docx comments sibling persistence failed");
              }
            }
          }

          return {
            kind: "finalized" as const,
            reservation:
              chatPlacement ??
              (await deps.repository.finalize(projectId, raw.intakeId, persisted.finalPath)),
          };
        }, projectId);
      };

      try {
        const folder = source ? `${ASSETS_FOLDER}/` : "";
        const name = renderFilename(parsed.value.name, parsed.value.extension);
        const outcome = await place(placedOf(claimed, folder + name));
        await deps.release.keys(tracked ? [incomingKey, claimed.objectKey] : [incomingKey]);
        return { ok: true, value: resultOf(outcome.reservation, source) };
      } catch (error) {
        if (uploadedSiblingKeys.length > 0) {
          await deps.release.keys(uploadedSiblingKeys);
        }
        emitEvent(deps.eventSink, {
          level: "warn",
          source: "context.upload-intake",
          name: "finish.failed",
          payload: {
            documentId: claimed.documentId,
            intakeId: claimed.intakeId,
            reason: error instanceof FinishFault ? error.message : "unexpected",
          },
        });
        return storageFailed;
      }
    },

    async status(input) {
      const reservation = await deps.repository.readByProject(
        input.projectId,
        input.intakeId,
        input.userId,
      );
      return statusOf(reservation, input.now ?? new Date());
    },

    async statuses(input) {
      const result = new Map<string, UploadIntakeStatus>();
      if (input.intakeIds.length === 0) return result;
      const now = input.now ?? new Date();
      const reservations = await deps.repository.readManyByProject(
        input.projectId,
        input.intakeIds,
      );
      for (const reservation of reservations) {
        result.set(reservation.intakeId, statusOf(reservation, now));
      }
      return result;
    },

    heartbeat(input) {
      return deps.repository.touch(input.projectId, input.intakeId, input.actorUserId);
    },

    async sweepAbandoned(now = new Date()) {
      const cutoff = new Date(now.getTime() - ABANDONED_AFTER_MS);
      let dropped = 0;
      for (;;) {
        const rows = await deps.repository.listAbandoned(cutoff, SWEEP_BATCH);
        for (const row of rows) {
          // The row goes first. Its conditional delete is atomic against claim and finalize, so
          // only the sweep that wins it releases: a finish or start that touched the row after
          // the list leaves it and its objects alone.
          if (!(await deps.repository.dropAbandoned(row.projectId, row.intakeId, cutoff))) continue;
          dropped += 1;
          await deps.release.keys([
            incomingObjectKey(row.projectId, row.documentId),
            row.objectKey,
          ]);
        }
        if (rows.length < SWEEP_BATCH) return dropped;
      }
    },
  };
}
