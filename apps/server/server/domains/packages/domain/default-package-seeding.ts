import { DEFAULT_AGENT_SLUG } from "@meridian/contracts/agents";
import type { AgentSourceSnapshot } from "./compile-package.js";
import { rewriteBlock } from "./mars.js";

export function readBuiltinPackages(defaultModel: string): AgentSourceSnapshot[] {
  return [generalAgentSource(defaultModel)];
}

export function generalAgentSource(model: string): AgentSourceSnapshot {
  const frontmatter = rewriteBlock([
    ["name", "General"],
    ["description", "General-purpose assistant."],
    ["model", model],
  ]);
  return {
    coordinate: "meridian/general",
    files: {
      "mars.toml": '[package]\nname = "meridian-general"\nversion = "0.1.0"\nschema = 1\n',
      [`agents/${DEFAULT_AGENT_SLUG}.md`]: `---\n${frontmatter}---\n`,
    },
  };
}
