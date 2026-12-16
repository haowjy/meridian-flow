import type { Filetype, UploadOwner } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { projects, threads, uploadIntakes } from "@meridian/database/schema";
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { spaceAccessFor } from "../../../shared/space-membership.js";
import { chatVisibleToSql } from "../../../shared/space-visibility.js";
import { chatUploadUri, createTreeReader } from "../../tree/index.js";
import type { ProjectHintPort } from "../ports/project-hints.js";
import {
  claimedOf,
  type PlacedUpload,
  placedOf,
  type ReserveUploadResult,
  type UploadIntakeRepository,
  type UploadReservation,
} from "./upload-intake.js";

type IntakeRow = typeof uploadIntakes.$inferSelect;

function mapRow(row: IntakeRow, chatRef: string | null): UploadReservation {
  return {
    projectId: row.projectId,
    intakeId: row.intakeId,
    actorUserId: row.actorUserId,
    documentId: row.documentId,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    finalPath: row.finalPath,
    objectKey: row.objectKey,
    canonicalUri: row.finalPath && row.ownerThreadId ? chatUploadUri(chatRef, row.finalPath) : null,
    fileType: row.fileType as Filetype | null,
    state: row.state as UploadReservation["state"],
    updatedAt: row.updatedAt,
    owner: row.ownerThreadId
      ? { kind: "chat", chatId: row.ownerThreadId, chatRef }
      : { kind: "source" },
  };
}

const chatRefJoin = (id: typeof uploadIntakes.ownerThreadId) => eq(threads.id, id);

async function readReservation(
  db: Database,
  projectId: string,
  intakeId: string,
  viewerUserId?: string,
) {
  const [row] = await currentDrizzleDb(db)
    .select({ intake: uploadIntakes, chatRef: threads.ref })
    .from(uploadIntakes)
    .leftJoin(threads, chatRefJoin(uploadIntakes.ownerThreadId))
    .where(
      and(
        eq(uploadIntakes.projectId, projectId as never),
        eq(uploadIntakes.intakeId, intakeId),
        viewerUserId === undefined
          ? undefined
          : or(
              isNull(uploadIntakes.ownerThreadId),
              chatVisibleToSql(uploadIntakes.projectId, viewerUserId, {
                visibility: sql`coalesce(${threads.visibility}, 'private')`,
                createdByUserId: uploadIntakes.actorUserId,
                draftId: threads.draftId,
              }),
            ),
      ),
    )
    .limit(1);
  return row ? mapRow(row.intake, row.chatRef) : null;
}

async function canEditProject(db: Database, projectId: string, actorUserId: string) {
  const [project] = await currentDrizzleDb(db)
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.id, projectId as never), spaceAccessFor(actorUserId, "edit")))
    .limit(1);
  return Boolean(project);
}

async function resolveOwner(
  db: Database,
  owner: Extract<UploadOwner, { kind: "chat" }>,
  actorUserId: string,
) {
  const activeDb = currentDrizzleDb(db);
  if (!(await canEditProject(db, owner.projectId, actorUserId))) return null;
  const [chat] = await activeDb
    .select({
      ref: threads.ref,
      kind: threads.kind,
      projectId: threads.projectId,
      createdBy: threads.createdByUserId,
      deletedAt: threads.deletedAt,
    })
    .from(threads)
    .where(eq(threads.id, owner.chatId as never))
    .limit(1);
  if (
    chat &&
    (chat.kind !== "primary" ||
      chat.projectId !== owner.projectId ||
      chat.createdBy !== actorUserId ||
      chat.deletedAt)
  )
    return null;
  return { chatRef: chat?.ref ?? null };
}

export function createDrizzleUploadIntakeRepository(
  db: Database,
  hints: Pick<ProjectHintPort, "publishChatUploadsHint">,
): UploadIntakeRepository {
  async function chatRefOf(chatId: string | null): Promise<string | null> {
    if (chatId === null) return null;
    const [thread] = await currentDrizzleDb(db)
      .select({ ref: threads.ref })
      .from(threads)
      .where(eq(threads.id, chatId as never))
      .limit(1);
    return thread?.ref ?? null;
  }

  return {
    transaction: (operation, projectId) =>
      runInDrizzleTransaction(
        db,
        {
          label: "upload.finalize",
          retryMissingWriteKeys: true,
          writeKeys: { projects: [projectId] },
        },
        operation,
      ),
    async reserve(input): Promise<ReserveUploadResult> {
      return runInDrizzleTransaction(
        db,
        { label: "upload.reserve", writeKeys: { projects: [input.owner.projectId] } },
        async () => {
          const activeDb = currentDrizzleDb(db);
          const { owner: requester } = input;
          const existing = await readReservation(db, requester.projectId, input.intakeId);
          if (existing) {
            if (
              existing.actorUserId !== input.actorUserId ||
              (existing.owner.kind === "chat" ? existing.owner.chatId : null) !==
                (input.owner.kind === "chat" ? input.owner.chatId : null) ||
              existing.filename !== input.filename ||
              existing.sizeBytes !== input.sizeBytes
            )
              return { kind: "conflict" };
            if (existing.state === "reserved" || existing.state === "object_stored")
              await activeDb
                .update(uploadIntakes)
                .set({ updatedAt: new Date() })
                .where(
                  and(
                    eq(uploadIntakes.projectId, requester.projectId as never),
                    eq(uploadIntakes.intakeId, input.intakeId),
                  ),
                );
            return { kind: "existing", reservation: existing };
          }
          const placement =
            requester.kind === "chat"
              ? await resolveOwner(db, requester, input.actorUserId)
              : (await canEditProject(db, requester.projectId, input.actorUserId))
                ? { chatRef: null }
                : null;
          if (!placement) return { kind: "owner_unavailable" };
          const documentId = input.intakeId;
          if (
            requester.kind === "source" &&
            (await createTreeReader(db).ownerOfDocument(documentId as never))
          )
            return { kind: "conflict" };
          const [created] = await activeDb
            .insert(uploadIntakes)
            .values({
              projectId: requester.projectId as never,
              intakeId: input.intakeId,
              actorUserId: input.actorUserId as never,
              ownerThreadId: requester.kind === "chat" ? (requester.chatId as never) : null,
              documentId: documentId as never,
              filename: input.filename,
              mimeType: input.mimeType,
              sizeBytes: input.sizeBytes,
              objectKey: `uploads/${requester.projectId}/${documentId}`,
            })
            .returning();
          if (!created) throw new Error("Upload intake was not created");
          return { kind: "reserved", reservation: mapRow(created, placement.chatRef) };
        },
      );
    },
    async readOwned(owner, intakeId, actorUserId) {
      const reservation = await readReservation(db, owner.projectId, intakeId);
      if (reservation?.actorUserId !== actorUserId) return null;
      const held = reservation.owner;
      return held.kind === owner.kind &&
        (held.kind === "source" || (owner.kind === "chat" && held.chatId === owner.chatId))
        ? reservation
        : null;
    },
    readByProject: (projectId, intakeId, viewerUserId) =>
      readReservation(db, projectId, intakeId, viewerUserId),
    async readManyByProject(projectId, intakeIds) {
      if (intakeIds.length === 0) return [];
      const rows = await currentDrizzleDb(db)
        .select({ intake: uploadIntakes, chatRef: threads.ref })
        .from(uploadIntakes)
        .leftJoin(threads, chatRefJoin(uploadIntakes.ownerThreadId))
        .where(
          and(
            eq(uploadIntakes.projectId, projectId as never),
            inArray(uploadIntakes.intakeId, [...intakeIds]),
          ),
        );
      return rows.map((row) => mapRow(row.intake, row.chatRef));
    },
    async touch(projectId, intakeId, actorUserId) {
      const updated = await currentDrizzleDb(db)
        .update(uploadIntakes)
        .set({ updatedAt: new Date() })
        .where(
          and(
            eq(uploadIntakes.projectId, projectId as never),
            eq(uploadIntakes.intakeId, intakeId),
            eq(uploadIntakes.actorUserId, actorUserId as never),
            sql`${uploadIntakes.state} IN ('reserved', 'object_stored')`,
          ),
        )
        .returning({ intakeId: uploadIntakes.intakeId });
      return updated.length > 0;
    },
    async claim(input) {
      return runInDrizzleTransaction(
        db,
        { label: "upload.claim", writeKeys: { projects: [input.projectId] } },
        async () => {
          const activeDb = currentDrizzleDb(db);
          const [row] = await activeDb
            .select()
            .from(uploadIntakes)
            .where(
              and(
                eq(uploadIntakes.projectId, input.projectId as never),
                eq(uploadIntakes.intakeId, input.intakeId),
              ),
            )
            .limit(1);
          if (!row) return { kind: "gone" };
          if (row.state !== "reserved")
            return {
              kind: "existing",
              reservation: mapRow(row, await chatRefOf(row.ownerThreadId)),
            };
          const [claimed] = await activeDb
            .update(uploadIntakes)
            .set({
              state: "object_stored",
              fileType: input.fileType,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(uploadIntakes.projectId, input.projectId as never),
                eq(uploadIntakes.intakeId, input.intakeId),
                eq(uploadIntakes.state, "reserved"),
              ),
            )
            .returning();
          if (!claimed) throw new Error("Upload intake changed before claim");
          return {
            kind: "claimed",
            reservation: mapRow(claimed, await chatRefOf(claimed.ownerThreadId)),
          };
        },
      );
    },
    async readForFinalize(projectId, intakeId) {
      const reservation = await readReservation(db, projectId, intakeId);
      if (!reservation) throw new Error("Upload reservation unavailable during finalize");
      return reservation;
    },
    // Matches the upload_intakes_chat_path unique index, which spans all actors on (project_id, owner_thread_id, final_path).
    async chatPathTaken(projectId, chatId, path) {
      const [row] = await currentDrizzleDb(db)
        .select({ id: uploadIntakes.documentId })
        .from(uploadIntakes)
        .where(
          and(
            eq(uploadIntakes.projectId, projectId),
            eq(uploadIntakes.ownerThreadId, chatId),
            eq(uploadIntakes.state, "finalized"),
            eq(uploadIntakes.finalPath, path),
          ),
        );
      return Boolean(row);
    },
    async finalize(projectId, intakeId, finalPath): Promise<PlacedUpload> {
      const [row] = await currentDrizzleDb(db)
        .update(uploadIntakes)
        .set({ state: "finalized", updatedAt: new Date(), finalPath })
        .where(
          and(
            eq(uploadIntakes.projectId, projectId as never),
            eq(uploadIntakes.intakeId, intakeId),
            eq(uploadIntakes.state, "object_stored"),
          ),
        )
        .returning();
      if (!row) throw new Error("Upload reservation unavailable during finalize");
      if (row.ownerThreadId) {
        const [thread] = await currentDrizzleDb(db)
          .select({
            visibility: threads.visibility,
            creator: threads.createdByUserId,
          })
          .from(threads)
          .where(eq(threads.id, row.ownerThreadId));
        hints.publishChatUploadsHint(
          projectId,
          thread ? (thread.visibility === "private" ? thread.creator : undefined) : row.actorUserId,
        );
      }
      return placedOf(claimedOf(mapRow(row, await chatRefOf(row.ownerThreadId))));
    },
    async insertFinalizedChatSibling(input): Promise<PlacedUpload | null> {
      const [row] = await currentDrizzleDb(db)
        .insert(uploadIntakes)
        .values({
          projectId: input.projectId as never,
          intakeId: input.intakeId,
          actorUserId: input.actorUserId as never,
          ownerThreadId: input.chatId as never,
          documentId: input.documentId as never,
          filename: input.filename,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          objectKey: input.objectKey,
          fileType: input.fileType,
          finalPath: input.finalPath,
          state: "finalized",
        })
        .onConflictDoNothing()
        .returning();
      if (!row) return null;
      return placedOf(claimedOf(mapRow(row, await chatRefOf(row.ownerThreadId))));
    },
    async listAbandoned(cutoff, limit) {
      return currentDrizzleDb(db)
        .select({
          projectId: uploadIntakes.projectId,
          intakeId: uploadIntakes.intakeId,
          documentId: uploadIntakes.documentId,
          objectKey: uploadIntakes.objectKey,
        })
        .from(uploadIntakes)
        .where(
          and(
            sql`${uploadIntakes.state} IN ('reserved', 'object_stored')`,
            lt(uploadIntakes.updatedAt, cutoff),
          ),
        )
        .orderBy(uploadIntakes.updatedAt)
        .limit(limit);
    },
    async dropAbandoned(projectId, intakeId, cutoff) {
      const drop = async () => {
        const dropped = await currentDrizzleDb(db)
          .delete(uploadIntakes)
          .where(
            and(
              eq(uploadIntakes.projectId, projectId as never),
              eq(uploadIntakes.intakeId, intakeId),
              sql`${uploadIntakes.state} IN ('reserved', 'object_stored')`,
              lt(uploadIntakes.updatedAt, cutoff),
            ),
          )
          .returning({ intakeId: uploadIntakes.intakeId });
        return dropped.length > 0;
      };
      const scope = { label: "upload.drop_abandoned", writeKeys: { projects: [projectId] } };
      return runInDrizzleTransaction(db, scope, drop);
    },
  };
}
