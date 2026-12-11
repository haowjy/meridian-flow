import { serializeTransport } from "@meridian/contracts/protocol";
import type { TurnId } from "@meridian/contracts/runtime";
import { createError, defineEventHandler, getRouterParam } from "nitro/h3";
import { requireThreadOwner, toClientSafeBlock } from "../../../../../domains/threads/index.js";
import { requireAppUser } from "../../../../../lib/auth-gate.js";
import { isUuid } from "../../../../../shared/uuid.js";

export default defineEventHandler(async (event) => {
  const { app, user } = await requireAppUser(event);
  const threadId = getRouterParam(event, "threadId") ?? "";
  const blockId = getRouterParam(event, "blockId") ?? "";
  if (!isUuid(threadId) || !isUuid(blockId)) {
    throw createError({ statusCode: 400, statusMessage: "Invalid block reference" });
  }

  return serializeTransport(
    await app.threadRepos.readSnapshot(async () => {
      const thread = await requireThreadOwner(
        { threads: app.threadRepos.threads },
        threadId,
        user.userId,
        { read: true },
      );
      const block = await app.threadRepos.blocks.findById(blockId);
      if (!block) {
        throw createError({ statusCode: 404, statusMessage: "Block not found" });
      }
      const turn = await app.threadRepos.turns.findById(block.turnId as TurnId);
      if (!turn || turn.threadId !== thread.id) {
        throw createError({ statusCode: 404, statusMessage: "Block not found" });
      }
      return { block: toClientSafeBlock(block, { full: true }) };
    }),
  );
});
