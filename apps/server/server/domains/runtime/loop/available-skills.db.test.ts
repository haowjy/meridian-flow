import { describe, expect, it } from "vitest";
import { useRollbackTestDatabase } from "../../../test-support/drizzle-reset.js";
import { seedThreadProject } from "../../../test-support/thread-fixtures.js";
import { createDrizzleRepositoriesForTest } from "../../../test-support/thread-repositories.js";
import {
  createBoundAgentCatalog,
  createDrizzleAgentRevisionStore,
  noLevelFiles,
  resolveAgentConfiguration,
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
    const launch = {
      coordinate: "meridian-launch-agents",
      files: {
        "mars.toml": '[package]\nname = "launch"\nversion = "0.1.0"\nschema = 1\n',
        "agents/writer.md": `---
name: Writer
mode: primary
model: fixture-model
skills:
  available:
    - creative-writing-modes
    - hidden-from-model
---

You are Writer.
`,
        "skills/creative-writing-modes/SKILL.md": skillMd(
          "creative-writing-modes",
          "Modes for putting prose on the page.",
        ),
        "skills/hidden-from-user/SKILL.md": skillMd("hidden-from-user", "Hidden from slash.", {
          userInvocable: false,
        }),
        "skills/hidden-from-model/SKILL.md": skillMd("hidden-from-model", "Hidden from skill().", {
          modelInvocable: false,
        }),
      },
    };
    const installed = await agentRevisions.installSource(launch);
    const writerRow = installed.definitions.find((definition) => definition.slug === "writer");
    const writer = writerRow && (await agentRevisions.readRevision(writerRow.id));
    if (!writer) throw new Error("Writer definition missing");
    const configuration = await resolveAgentConfiguration({
      modelUnavailable: () => [],
      revision: writer,
      store: agentRevisions,
      modelFor: (name) => name ?? "fixture-model",
    });
    const agentCatalog = createBoundAgentCatalog({
      offeredModels: [],
      store: agentRevisions,
      levelFiles: noLevelFiles,
      builtins: [launch],
      modelFor: (name) => name ?? "fixture-model",
      unavailableReasons: () => [],
      modelUnavailable: () => [],
    });
    const thread = await repos.threads.create({
      aiWriteMode: "direct",
      userId: project.userId,
      projectId: project.id,
      title: "Writer chat",
    });
    await agentRevisions.bindThread(thread.id, writer.id, configuration, null);

    const userCatalog = await resolveThreadUserInvocableSkills({
      thread,
      agentCatalog,
      agentRevisions,
    });
    expect(userCatalog.map((skill) => skill.slug)).toEqual([
      "creative-writing-modes",
      "hidden-from-model",
    ]);
    expect(await resolveThreadModelAvailableSkills({ thread, agentRevisions })).toEqual([
      {
        slug: "creative-writing-modes",
        name: "creative-writing-modes",
        description: "Modes for putting prose on the page.",
      },
    ]);
  });
});
