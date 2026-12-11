import type { ProjectId } from "@meridian/contracts/runtime";
import { describe, expect, it } from "vitest";
import { createInMemoryWorkRepository } from "../../projects/adapters/work-repository/in-memory.js";
import { getProjectChatFeedPage, ProjectChatFeedWorkUnavailableError } from "./chat-feed.js";

describe("getProjectChatFeedPage", () => {
  it("rejects a Work owned by another project", async () => {
    const works = createInMemoryWorkRepository();
    const foreignWork = await works.create({
      projectId: "another-project" as ProjectId,
      name: "Elsewhere",
    });

    await expect(
      getProjectChatFeedPage({
        repository: {
          async queryPage() {
            throw new Error("Unexpected feed query");
          },
        },
        works,
        projectId: "project",
        userId: "user",
        workFilter: { kind: "work", workId: foreignWork.id },
      }),
    ).rejects.toBeInstanceOf(ProjectChatFeedWorkUnavailableError);
  });

  it("rejects a soft-deleted Work", async () => {
    const works = createInMemoryWorkRepository();
    const work = await works.create({ projectId: "project" as ProjectId, name: "Deleted" });
    await works.softDelete(work.id, work.projectId);

    await expect(
      getProjectChatFeedPage({
        repository: {
          async queryPage() {
            throw new Error("Unexpected feed query");
          },
        },
        works,
        projectId: "project",
        userId: "user",
        workFilter: { kind: "work", workId: work.id },
      }),
    ).rejects.toBeInstanceOf(ProjectChatFeedWorkUnavailableError);
  });
});
