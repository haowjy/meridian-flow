import {
  type BranchThreadResponse,
  branchThreadRequestSchema,
  serializeTransport,
} from "@meridian/contracts/protocol";
import { createError, defineEventHandler, getRouterParam, readBody } from "nitro/h3";
import {
  HandBackConflictError,
  InvalidBranchTargetError,
} from "../../../../domains/runtime/index.js";
import { buildThreadSnapshot } from "../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../lib/auth-gate.js";
import { requireRequestId } from "../../../../lib/request-id.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const threadId = requireRequestId(getRouterParam(event, "threadId"), "threadId");
  await app.threadRuntime.requireOwnedThread(threadId, user.userId, { send: true });
  const parsed = branchThreadRequestSchema.safeParse(await readBody(event));
  if (!parsed.success) throw createError({ statusCode: 400, message: "invalid_branch" });
  try {
    const { handedBack } = await app.delivery.switchBranch(threadId, parsed.data);
    const snapshot = await buildThreadSnapshot(
      app.threadRepos,
      app.threadEventHub,
      app.threadRuntime,
      threadId,
    );
    return serializeTransport({ snapshot, handedBack } satisfies BranchThreadResponse);
  } catch (error) {
    if (error instanceof InvalidBranchTargetError)
      throw createError({ statusCode: 400, message: error.code });
    if (error instanceof HandBackConflictError)
      throw createError({ statusCode: 409, message: error.code });
    throw error;
  }
});
