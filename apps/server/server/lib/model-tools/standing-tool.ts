import type { ThreadId } from "@meridian/contracts/runtime";
import type { ToolHandlerContext } from "../../domains/runtime/index.js";
import { type ToolWiringDeps, toolError } from "./tool-context.js";

export function createStandingHandler(deps: ToolWiringDeps) {
  return async (_input: unknown, ctx: ToolHandlerContext) => {
    const thread = await deps.threads.findById(ctx.threadId as ThreadId);
    if (!thread || thread.deletedAt) {
      return toolError({ message: `Thread unavailable: ${ctx.threadId}` });
    }
    const connectionGrant = ctx.held?.connections.grant;
    const heldConnections = ctx.held?.connections.triples;
    const [attachedSpaces, connections] = await Promise.all([
      deps.listSpaceMounts({ spaceId: thread.projectId, userId: thread.userId }),
      (async () => {
        if (!deps.connections) return undefined;
        if (connectionGrant) {
          if (!connectionGrant.call && !connectionGrant.describe) return undefined;
          return heldConnections?.length
            ? heldConnections.map((connection) => connection.name)
            : undefined;
        }
        const baked = (await deps.connections.bake(thread)).bakedConnections;
        return baked.length ? baked.map((connection) => connection.name) : undefined;
      })(),
    ]);
    const { text } = await deps.workContext.renderStanding({
      threadId: thread.id,
      workBinding: ctx.workBinding,
      attachedSpaces,
      connections,
    });
    return { output: text };
  };
}
