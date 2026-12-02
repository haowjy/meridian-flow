import type { ReadCommand, WriteOutcome } from "@meridian/agent-edit/integration";
import { parseToolAddress } from "@meridian/contracts/address";
import type { FileDestination } from "../../file-policy/index.js";
import type { AgentEditCore, RoutedReadContext } from "./agent-edit-cores.js";

export type AgentEditRouter = {
  read(command: ReadCommand, context: RoutedReadContext): Promise<WriteOutcome>;
};

export function createAgentEditRouter(input: { core: AgentEditCore }): AgentEditRouter {
  return {
    async read(command, routed) {
      const { grant, liveVersion } = routed;
      const destination: FileDestination = liveVersion ? { kind: "live" } : grant.destination;
      const written = liveVersion ? null : parseToolAddress(command.file);
      const draftedPath = written && written.mount.kind !== grant.facts.mount.kind;
      const label =
        destination.kind === "draft"
          ? { version: "draft" as const, draftWork: destination.ownerHandle ?? "/" }
          : draftedPath
            ? { version: "draft" as const, draftWork: grant.facts.ownerWork?.handle ?? "/" }
            : { version: "live" as const };
      const context = { ...routed, linkView: linkViewOf(destination) };
      const outcome = await input.core.read(
        command,
        command.format === "edits" ? { ...context, frontiers: undefined } : context,
      );
      if (outcome.isError) return outcome;
      const read = outcome.result.read;
      return read
        ? { ...outcome, result: { ...outcome.result, read: { ...read, ...label } } }
        : outcome;
    },
  };
}

export const linkViewOf = (destination: FileDestination) =>
  destination.kind === "draft"
    ? ({ kind: "draft", draftId: destination.draftId } as const)
    : ({ kind: "live" } as const);
