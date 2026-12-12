import {
  meridianErrorFromSystem,
  type SendMessageRequest,
  type SendMessageResponse,
} from "@meridian/contracts/protocol";
import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import {
  createError,
  defineEventHandler,
  getRouterParam,
  readBody,
  setResponseStatus,
} from "nitro/h3";
import {
  AdmissionConflictError,
  InvalidAdmissionError,
} from "../../../../domains/runtime/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../lib/request-id.js";
import { throwHttpInterrupt } from "../../../../shared/interrupt-boundary.js";

export default defineEventHandler(async (event): Promise<SendMessageResponse> => {
  const { app, user } = await requireAppUser(event, "spend");
  const threadId = requireRequestId(getRouterParam(event, "threadId"), "threadId") as ThreadId;
  const body = ((await readBody<SendMessageRequest>(event)) ?? {}) as SendMessageRequest;
  await app.threadRuntime.requireOwnedThread(threadId, user.userId, { send: true });
  try {
    const result = await app.userTurnAdmission.admit({
      actorUserId: user.userId,
      threadId,
      submissionId: body.submissionId,
      blocks: body.blocks,
      references: body.references,
      activatedSkillSlugs: body.activatedSkillSlugs,
      editOfTurnId: body.editOfTurnId as TurnId | undefined,
    });
    if (result.kind === "retired") {
      throw createError({ statusCode: 409, message: "retired" });
    }
    if (result.kind === "rejected") {
      if (result.code === "work_unavailable") {
        throwHttpInterrupt(meridianErrorFromSystem(result.code, "This Work is unavailable."), 409);
      }
      throw createError({
        statusCode: result.code === "invalid_message" ? 400 : 409,
        message: result.code,
      });
    }
    setResponseStatus(event, 202);
    return {
      threadId,
      userTurnId: result.userTurnId,
      runStateVersion: result.runStateVersion,
      resumeAfterSeq: result.resumeAfterSeq,
      snapshotFloorNextSeq: result.snapshotFloorNextSeq,
      status: "accepted",
      ...(result.handedBack ? { handedBack: result.handedBack } : {}),
    };
  } catch (error) {
    if (error instanceof InvalidAdmissionError)
      throw createError({ statusCode: 400, message: error.code });
    if (error instanceof AdmissionConflictError)
      throw createError({ statusCode: 409, message: error.code });
    throw error;
  }
});
