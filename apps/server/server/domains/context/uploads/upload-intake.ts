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
import {
  classifyUpload,
  type ImageDimensions,
  inspectImageHead,
  intakeFilename,
  normalizeFilename,
  normalizeMime,
  PREVIEW_SOURCE_MAX_BYTES,
  saveImagePreview,
  TRACKED_TEXT_PERFORMANCE_FENCE_BYTES,
} from "../../file-intake/index.js";
import { type EventSink, emitEvent } from "../../observability/index.js";
import {
  createObjectStorageUrl,
  incomingObjectKey,
  type ObjectRelease,
  type ObjectStorePort,
} from "../../storage/index.js";
import { projectBrowseContextUri } from "../browse-layer-scheme.js";
import type { ContextPort } from "../ports/context-port.js";

// Enough of an image's start to show its size past a phone's EXIF block; file type is judged from the first CLASSIFY_BYTES.
const HEAD_BYTES = 64 * 1024;
const CLASSIFY_BYTES = 8 * 1024;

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
  /** The type the writer's browser declared; the signed PUT carries exactly this. */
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
  readByProject(projectId: string, intakeId: string): Promise<UploadReservation | null>;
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
    storageUrl: string | null;
    hasPreview: boolean;
    imageDimensions: ImageDimensions | null;
    previewDimensions: ImageDimensions | null;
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
  status(input: { projectId: string; intakeId: string; now?: Date }): Promise<UploadIntakeStatus>;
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

function decodeText(bytes: Uint8Array): string | null {
  const label =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? "utf-16le"
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? "utf-16be"
        : "utf-8";
  try {
    return new TextDecoder(label, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

async function classifyStored(
  objectStore: ObjectStorePort,
  upload: Pick<UploadReservation, "objectKey" | "filename" | "mimeType" | "sizeBytes">,
  head: Uint8Array,
) {
  const { objectKey, filename, mimeType: declaredMimeType, sizeBytes } = upload;
  let { fileType, mimeType } = await classifyUpload({
    filename,
    mimeType: declaredMimeType,
    bytes: head.subarray(0, CLASSIFY_BYTES),
  });
  const headWasText = classifyFiletype(fileType).kind === "tracked";
  let whole: Buffer | null = null;
  let text: string | null = null;
  let imageDimensions: ImageDimensions | null = null;
  const readWhole = async () => {
    const got = await objectStore.get(objectKey, { maxBytes: sizeBytes });
    if (!got.ok || got.value.bytes.byteLength !== sizeBytes)
      throw new Error("stored object could not be read whole");
    return Buffer.from(got.value.bytes);
  };
  if (headWasText && sizeBytes <= TRACKED_TEXT_PERFORMANCE_FENCE_BYTES) {
    whole = await readWhole();
    text = decodeText(whole);
    if (text === null) fileType = "binary";
    else
      ({ fileType, mimeType } = await classifyUpload({
        filename,
        mimeType: declaredMimeType,
        bytes: whole,
      }));
  } else if (headWasText) {
    fileType = "binary";
  } else {
    const inspected = await inspectImageHead(head);
    imageDimensions = inspected.dimensions;
    if (sizeBytes <= PREVIEW_SOURCE_MAX_BYTES && inspected.needsPreview) {
      whole = await readWhole();
    }
  }
  const keptAsFile = headWasText && classifyFiletype(fileType).kind !== "tracked";
  return {
    fileType,
    mimeType,
    whole,
    text,
    imageDimensions,
    parsed: uploadName({ filename, mimeType }, fileType, keptAsFile),
  };
}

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
            { sizeBytes: reservation.sizeBytes, mimeType: reservation.mimeType },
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
      if (current.state === "reserved") {
        // Copy first, then read only the final key: a PUT through the signed URL after this
        // point changes the incoming object, not the final one. Two finishes overlapping can
        // still copy over the final key after the other read it (known limit, see CONTEXT.md).
        const copied = await deps.objectStore.copy(incomingKey, current.objectKey);
        if (!copied.ok) {
          if (copied.error.code !== "not_found") return storageFailed;
          // Another finish may have moved the intake on and removed the incoming object.
          current = await read();
          if (!current) return conflict;
          if (current.state === "finalized") return finalized(current);
          if (current.state === "reserved") return { ok: false, error: { code: "not_uploaded" } };
        }
      }

      const stored = await deps.objectStore.readHead(current.objectKey, HEAD_BYTES);
      if (!stored.ok) {
        const after = stored.error.code === "not_found" ? await read() : current;
        return after ? storageFailed : conflict;
      }
      if (stored.value.sizeBytes !== current.sizeBytes) {
        await releaseAll(current);
        return { ok: false, error: { code: "size_mismatch" } };
      }

      const { sizeBytes } = current;
      let classified: Awaited<ReturnType<typeof classifyStored>>;
      try {
        classified = await classifyStored(deps.objectStore, current, stored.value.head);
      } catch {
        return storageFailed;
      }
      const {
        fileType,
        mimeType,
        whole,
        text,
        imageDimensions: headDimensions,
        parsed,
      } = classified;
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
      const storageUrl = createObjectStorageUrl(claimed.objectKey);
      const preview =
        !tracked && whole
          ? await saveImagePreview({
              objectStore: deps.objectStore,
              storageUrl,
              bytes: whole,
              onFailure: (reason) =>
                emitEvent(deps.eventSink, {
                  level: "warn",
                  source: "context.upload-intake",
                  name: "image_preview.failed",
                  payload: { documentId: claimed.documentId, reason },
                }),
            })
          : { hasPreview: false, dimensions: null, previewDimensions: null };
      const hasPreview = preview.hasPreview;
      const imageDimensions = tracked ? null : (preview.dimensions ?? headDimensions);
      const previewDimensions = tracked ? null : preview.previewDimensions;

      const place = async (placed: PlacedUpload) => {
        return deps.repository.transaction(async () => {
          const current = await deps.repository.readForFinalize(projectId, raw.intakeId);
          if (current.state === "finalized")
            return { kind: "finalized" as const, reservation: placedOf(claimedOf(current)) };
          // The project write key serializes allocation; a committed attachment never changes name.
          const chat = placed.owner.kind === "chat" ? placed.owner : null;
          const chatPlacement = chat
            ? await (async () => {
                const taken = (path: string) =>
                  deps.repository.chatPathTaken(projectId, chat.chatId, path);
                const name = placed.finalPath;
                const id = idHex(placed.documentId);
                let path = name;
                for (let width = 4; await taken(path); width += 1)
                  path = entrySegment(
                    name,
                    width <= id.length ? id.slice(0, width) : id + width.toString(16),
                  );
                return deps.repository.finalize(projectId, raw.intakeId, path);
              })()
            : null;
          const persisted = await deps.content.persist({
            reservation: chatPlacement ?? placed,
            text: text ?? "",
            actorUserId: raw.actorUserId,
            mimeType,
            sizeBytes,
            storageUrl: tracked ? null : storageUrl,
            hasPreview,
            imageDimensions,
            previewDimensions,
            ...(source ? { source } : {}),
          });
          if (!persisted.ok) throw new FinishFault("upload persistence failed");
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
      const reservation = await deps.repository.readByProject(input.projectId, input.intakeId);
      if (!reservation) return { state: "missing" };
      if (reservation.state === "finalized") {
        return { state: "finalized", documentId: reservation.documentId };
      }
      const now = input.now ?? new Date();
      if (reservation.updatedAt.getTime() < now.getTime() - UPLOAD_STALE_MS) {
        return { state: "expired" };
      }
      return { state: "uploading" };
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
