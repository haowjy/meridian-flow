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
    const [attachedSpaces, connectionsCatalogue] = await Promise.all([
      deps.listSpaceMounts?.({ spaceId: thread.projectId, userId: thread.userId }) ?? [],
      (async () => {
        if (!deps.connections) return null;
        if (connectionGrant) {
          if (!connectionGrant.call && !connectionGrant.describe) return null;
          if (!heldConnections?.length) return null;
          return deps.connections.catalogue
            ? deps.connections.catalogue(heldConnections)
            : (await deps.connections.bake(thread)).catalogue;
        }
        return (await deps.connections.bake(thread)).catalogue;
      })(),
    ]);
    const { text } = await deps.workContext.renderStanding({
      threadId: thread.id,
      workBinding: ctx.workBinding,
      attachedSpaces,
      connectionsCatalogue,
    });
    return { output: text };
  };
}
