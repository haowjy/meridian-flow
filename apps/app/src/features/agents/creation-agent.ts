import type { AgentCatalogItem, AgentSelection } from "@meridian/contracts/agents";
import type { ThreadOverrides } from "@meridian/contracts/threads";
import type { AiWriteMode } from "@meridian/contracts/works";

export type PickableAgent = AgentCatalogItem & { selection: AgentSelection };
export type CreationAgent = Pick<PickableAgent, "selection" | "slug" | "name">;
export type CreationChoices = {
  workId?: string;
  agent?: CreationAgent;
  overrides?: ThreadOverrides;
  aiWriteMode?: AiWriteMode;
  /** Applies only while the new chat's Work is still `workId`. */
  draft?: { workId: string; draftId: string };
};

export function isPickable(agent: AgentCatalogItem): agent is PickableAgent {
  return agent.selection !== null && agent.unavailableReasons.length === 0;
}

export function pickableAgents(agents: readonly AgentCatalogItem[]): PickableAgent[] {
  return agents.filter((agent): agent is PickableAgent => agent.primary && isPickable(agent));
}

export type BoundAgent = { name: string | null; definitionRevisionId: string | null };

export function boundAgentRow<T extends AgentCatalogItem>(
  agents: readonly T[],
  bound: BoundAgent,
): T | null {
  return (
    agents.find((agent) => agent.selection?.definitionRevisionId === bound.definitionRevisionId) ??
    agents.find((agent) => agent.name === bound.name) ??
    null
  );
}

export function creationAgentOf(agent: PickableAgent): CreationAgent {
  return { selection: agent.selection, slug: agent.slug, name: agent.name };
}
