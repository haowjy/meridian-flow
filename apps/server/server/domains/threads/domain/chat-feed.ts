import type { WorkId } from "@meridian/contracts/runtime";
import type { ProjectChatFeedPage, ProjectChatSummary } from "@meridian/contracts/threads";
import { workLifecycleState } from "@meridian/contracts/works";
import type { WorkRepository } from "../../projects/index.js";
import type { ProjectChatFeedRepository } from "../ports/repositories.js";
import { getChatFeedPage } from "./chat-feed-page.js";

const PAGE_SIZE = 24;
const MAX_SEARCH_LENGTH = 200;

export class ProjectChatFeedWorkUnavailableError extends Error {
  constructor() {
    super("Work is not available in this project");
    this.name = "ProjectChatFeedWorkUnavailableError";
  }
}

export async function getProjectChatFeedPage(input: {
  repository: Pick<ProjectChatFeedRepository, "queryPage">;
  works: Pick<WorkRepository, "findById">;
  projectId: string;
  userId: string;
  cursor?: string | null;
  favorite?: boolean;
  search?: string | null;
  workId: WorkId | null;
  excludeWorkId?: WorkId | null;
  noWork?: boolean;
  pinnedFirst?: boolean;
}): Promise<ProjectChatFeedPage> {
  const workId = input.workId;
  if (workId) {
    const work = await input.works.findById(workId);
    if (!work || work.projectId !== input.projectId || workLifecycleState(work) === "deleted") {
      throw new ProjectChatFeedWorkUnavailableError();
    }
  }
  const search = input.search?.trim().slice(0, MAX_SEARCH_LENGTH) || null;
  const pinnedFirst = input.pinnedFirst ?? false;
  const favorite = input.favorite ?? false;
  const excludeWorkId = input.excludeWorkId ?? null;
  const noWork = input.noWork ?? false;
  return getChatFeedPage({
    cursor: input.cursor,
    invalidCursorMessage: "Invalid Project chat cursor",
    pageSize: PAGE_SIZE,
    pinnedFirst,
    fetchPage: (after, limit) =>
      input.repository.queryPage({
        projectId: input.projectId,
        userId: input.userId,
        after,
        limit,
        favorite,
        workId,
        excludeWorkId,
        noWork,
        pinnedFirst,
        search,
      }),
  });
}

export function getProjectChatSummary(input: {
  repository: Pick<ProjectChatFeedRepository, "querySummary">;
  projectId: string;
  userId: string;
  excludeWorkId?: WorkId | null;
  noWork?: boolean;
}): Promise<ProjectChatSummary> {
  return input.repository.querySummary({
    projectId: input.projectId,
    userId: input.userId,
    excludeWorkId: input.excludeWorkId ?? null,
    noWork: input.noWork ?? false,
  });
}
