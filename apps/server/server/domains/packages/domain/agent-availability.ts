import { canStartChat } from "./agent-invocation.js";
import { type AgentModels, chooseAgentModel } from "./agent-model.js";
import type { Combined } from "./combine-agents.js";
import { type CompiledAgent, isError } from "./compile-package.js";
import { skillPath } from "./mars.js";
import type { SkillEntry } from "./package-levels.js";
import { skillListingFromMarkdown } from "./skill-listing.js";

export const reasonsOf = (
  agent: Pick<CompiledAgent, "definition" | "diagnostics">,
  models: AgentModels,
  ownFile?: string,
  asPrimary = true,
): string[] => {
  const { definition } = agent;
  if (!definition) {
    return agent.diagnostics
      .filter(isError)
      .map((item) => (item.file === ownFile ? item.message : `${item.file}: ${item.message}`));
  }
  if (asPrimary && !canStartChat(definition.metadata)) {
    return ["You can't start a chat with this Agent."];
  }
  const model = chooseAgentModel(definition.metadata, models);
  if (!model) return ["No configured default model is available."];
  return models.modelUnavailable(model.model);
};

export const listingOf = (entry: Combined<SkillEntry>) =>
  entry.value && !entry.value.diagnostics.some(isError)
    ? {
        ...skillListingFromMarkdown(
          entry.value.package.files[skillPath(entry.value.slug)],
          entry.value.slug,
        ),
        slug: entry.slug,
        level: entry.level,
      }
    : null;
