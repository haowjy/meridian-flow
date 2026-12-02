import { describe, expect, it } from "vitest";
import { agentFixture } from "../../../test-support/agent-fixture.js";
import { useRollbackTestDatabase } from "../../../test-support/drizzle-reset.js";
import { seedThreadProject } from "../../../test-support/thread-fixtures.js";
import { createDrizzleRepositoriesForTest } from "../../../test-support/thread-repositories.js";
import {
  createBoundAgentCatalog,
  createDrizzleAgentRevisionStore,
  noLevelFiles,
} from "../../packages/index.js";
import {
  resolveThreadModelAvailableSkills,
  resolveThreadUserInvocableSkills,
} from "./available-skills.js";

const database = useRollbackTestDatabase();

const skillMd = (
  slug: string,
  description: string,
  flags?: { userInvocable?: boolean; modelInvocable?: boolean },
) => {
  const extra = [
    flags?.userInvocable === false ? "user-invocable: false" : null,
    flags?.modelInvocable === false ? "model-invocable: false" : null,
  ]
    .filter((line): line is string => line != null)
    .join("\n");
  return `---\nname: ${slug}\ndescription: ${description}${extra ? `\n${extra}` : ""}\n---\n\n${slug} body.\n`;
};

describe("skill catalogs", () => {
  it("drops user-invocable false from slash and model-invocable false from the model catalog", async () => {
    const project = await seedThreadProject(database.current);
    const repos = createDrizzleRepositoriesForTest(database.current);
    const agentRevisions = createDrizzleAgentRevisionStore(database.current);
    const fixture = agentFixture();
    const source = {
      ...fixture,
      files: {
        ...fixture.files,
        "agents/fixture-writer.md": `---
name: Fixture Writer
mode: primary
model: fixture-model
skills:
  available:
    - fixture-review
    - hidden-from-model
---

Write a scene.
`,
        "skills/hidden-from-user/SKILL.md": skillMd("hidden-from-user", "Hidden from slash.", {
          userInvocable: false,
        }),
        "skills/hidden-from-model/SKILL.md": skillMd("hidden-from-model", "Hidden from skill().", {
          modelInvocable: false,
        }),
      },
    };
    const agentCatalog = createBoundAgentCatalog({
      offeredModels: [],
      store: agentRevisions,
      levelFiles: noLevelFiles,
      builtins: [source],
      modelFor: (name) => name ?? "fixture-model",
      modelUnavailable: () => [],
    });
    const selection = (await agentCatalog.list(project.userId, {})).agents.find(
      (agent) => agent.slug === "fixture-writer",
    )?.selection;
    if (!selection) throw new Error("Writer not listed");
    const bound = await agentCatalog.resolvePrimary(project.userId, selection);
    if (!bound.ok) throw new Error("Writer definition missing");
    const thread = await repos.threads.create({
      aiWriteMode: "direct",
      userId: project.userId,
      projectId: project.id,
      title: "Writer chat",
    });
    await agentRevisions.bindThread(thread.id, bound.revision.id, bound.configuration, null);

    const userCatalog = await resolveThreadUserInvocableSkills({
      thread,
      agentCatalog,
      agentRevisions,
    });
    expect(userCatalog.map((skill) => skill.slug)).toEqual([
      "fixture-draft",
      "fixture-review",
      "hidden-from-model",
    ]);
    expect(await resolveThreadModelAvailableSkills({ thread, agentRevisions })).toEqual([
      {
        slug: "fixture-review",
        name: "fixture-review",
        description: "Review a scene.",
      },
    ]);
  });
});
