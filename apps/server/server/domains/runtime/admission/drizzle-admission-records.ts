import type { RetireAdmissionResult } from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { userTurnAdmissions } from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { lockThreadForMutation } from "../../../shared/thread-work-lock.js";
import type { AdmissionPersistencePort, AdmissionRecord } from "./user-turn-admission.js";

function map(row: typeof userTurnAdmissions.$inferSelect): AdmissionRecord {
  if (row.state === "accepted") {
    if (
      !row.fingerprint ||
      !row.userTurnId ||
      row.resumeAfterSeq === null ||
      row.snapshotFloorNextSeq === null
    ) {
      throw new Error("Accepted admission row is incomplete");
    }
    return {
      state: "accepted",
      fingerprint: row.fingerprint,
      response: {
        kind: "accepted",
        threadId: row.threadId,
        submissionId: row.submissionId,
        userTurnId: row.userTurnId,
        runStateVersion: row.runStateVersion ?? null,
        resumeAfterSeq: row.resumeAfterSeq,
        snapshotFloorNextSeq: row.snapshotFloorNextSeq,
      },
    };
  }
  return {
    state: row.state,
    fingerprint: row.fingerprint,
    code: row.rejectionCode ?? row.state,
  };
}

export function createDrizzleAdmissionRecords(db: Database): AdmissionPersistencePort {
  const read = async (threadId: string, submissionId: string) => {
    const [row] = await currentDrizzleDb(db)
      .select()
      .from(userTurnAdmissions)
      .where(
        and(
          eq(userTurnAdmissions.threadId, threadId as never),
          eq(userTurnAdmissions.submissionId, submissionId),
        ),
      )
      .limit(1);
    return row ? map(row) : null;
  };
  const insert: AdmissionPersistencePort["insert"] = async (request, record) => {
    await currentDrizzleDb(db)
      .insert(userTurnAdmissions)
      .values({
        threadId: request.threadId,
        submissionId: request.submissionId,
        actorUserId: request.actorUserId,
        fingerprint: record.fingerprint,
        state: record.state,
        ...(record.state === "accepted"
          ? {
              userTurnId: record.response.userTurnId,
              runStateVersion: record.response.runStateVersion,
              resumeAfterSeq: record.response.resumeAfterSeq,
              snapshotFloorNextSeq: record.response.snapshotFloorNextSeq,
            }
          : { rejectionCode: record.code }),
      });
  };
  return {
    lookup: read,
    insert,
    async retire(request): Promise<RetireAdmissionResult> {
      return runInDrizzleTransaction(db, async () => {
        await lockThreadForMutation(db, request.threadId);
        const existing = await read(request.threadId, request.submissionId);
        if (existing?.state === "accepted")
          return { ...existing.response, kind: "already-accepted" };
        if (existing?.state === "rejected")
          return { kind: "rejected", submissionId: request.submissionId, code: existing.code };
        if (!existing) {
          await insert(request, { state: "retired", fingerprint: null, code: "retired" });
        }
        return { kind: "retired", submissionId: request.submissionId, code: "retired" };
      });
    },
  };
}
