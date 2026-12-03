import { type AgentSelection, reasoningLevelSchema } from "@meridian/contracts/agents";
import type { PromptBakeAgent, Thread, Turn } from "@meridian/contracts/threads";
import { effortLevels } from "@meridian-flow/mars-schema";
import { type ModelInfo, resolveReasoning } from "@meridian-flow/runtime/gateway";
import { z } from "zod";
import {
  type AgentRevisionBinding,
  type AgentRevisionStore,
  AgentSelectionError,
  type BoundAgentCatalog,
} from "../../packages/index.js";
import { PromptEpochMetadataCodec } from "../../threads/index.js";

export const LOOP_RUNNER = "loop";

export const sentModelSetupSchema = z.object({
  modelId: z.string(),
  mediaLinkWindowSeconds: z.number().positive().nullish(),
  wire: z.enum(["anthropic", "openai", "gemini", "openai-compatible"]).nullable(),
  effort: reasoningLevelSchema.nullable(),
  resolvedEffort: reasoningLevelSchema.nullable(),
});

export function resolvedEffort(model: ModelInfo | undefined, effort: string | undefined) {
  if (!model) return null;
  const resolved = resolveReasoning(effort, model.reasoning, effortLevels());
  return resolved === "default" ? null : resolved.effort;
}

export function sameAgent(
  left: AgentSelection | null | undefined,
  right: AgentSelection | null | undefined,
): boolean {
  return left?.definitionRevisionId === right?.definitionRevisionId && left?.slug === right?.slug;
}

export function boundAgentIdentity(binding: AgentRevisionBinding): PromptBakeAgent | null {
  const { revision, configuration } = binding;
  return revision
    ? {
        slug: configuration.catalogSlug ?? revision.slug,
        definitionRevisionId: revision.id,
        name: revision.definition.metadata.name ?? revision.slug,
      }
    : null;
}

type SelectionDeps = {
  agentRevisions: Pick<AgentRevisionStore, "readThreadBinding">;
  agentCatalog: Pick<BoundAgentCatalog, "resolvePrimary">;
};

export async function selectThreadAgent(
  deps: SelectionDeps,
  thread: Thread,
  selection?: AgentSelection | null,
  actorId = thread.userId,
): Promise<AgentRevisionBinding> {
  const retained = await deps.agentRevisions.readThreadBinding(thread.id);
  if (!retained) throw new Error("Conversation has no retained Agent binding");
  if (!selection || sameAgent(selection, boundAgentIdentity(retained))) return retained;

  if (thread.kind !== "primary") throw new AgentSelectionError(selection.definitionRevisionId);
  const next = await deps.agentCatalog.resolvePrimary(
    actorId,
    selection,
    thread.projectId,
    "selected",
  );
  if (!next.ok) throw new AgentSelectionError(selection.definitionRevisionId);
  return { ...retained, revision: next.revision, configuration: next.configuration };
}

export function reasoningBeforeAgentSwap(turns: readonly Turn[], swapping: boolean): Set<string> {
  const boundary = swapping
    ? Number.POSITIVE_INFINITY
    : turns.reduce((latest, turn) => {
        if (turn.status !== "complete" || !turn.promptBakeId) return latest;
        const epoch = PromptEpochMetadataCodec.safeParse(turn.metadata).data;
        return epoch?.cause === "swap" ? Math.max(latest, turn.position) : latest;
      }, -1);
  return new Set(turns.filter((turn) => turn.position < boundary).map(({ id }) => id));
}
