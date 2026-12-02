import type { AgentSourceSnapshot } from "../domains/packages/index.js";

export function agentFixture(): AgentSourceSnapshot {
  return {
    coordinate: "test/agent-fixture",
    files: {
      "mars.toml": '[package]\nname = "agent-fixture"\nversion = "0.1.0"\nschema = 1\n',
      "agents/fixture-writer.md": `---
name: Fixture Writer
mode: primary
subagents: [fixture-reviewer]
skills:
  available: [fixture-review, fixture-draft]
---

Write a scene.
`,
      "agents/fixture-reviewer.md": `---
name: Fixture Reviewer
mode: primary
tools: { edit: deny }
skills:
  available: [fixture-review]
---

Read and review a scene without editing it.
`,
      "skills/fixture-draft/SKILL.md": `---
name: fixture-draft
description: Draft a scene.
---

Give the viewpoint character a goal.
`,
      "skills/fixture-review/SKILL.md": `---
name: fixture-review
description: Review a scene.
---

# Point of view


Check that the scene has a clear point of view.
`,
      "skills/fixture-review/resources/checklist.md": "Check point of view.\n",
    },
  };
}
