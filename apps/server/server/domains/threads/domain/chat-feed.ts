import type { ChatWorkFilter, ProjectChatFeedPage } from "@meridian/contracts/threads";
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
  search?: string | null;
  workFilter?: ChatWorkFilter;
  pinnedFirst?: boolean;
}): Promise<ProjectChatFeedPage> {
  const workFilter: ChatWorkFilter = input.workFilter ?? { kind: "all" };
  if (workFilter.kind === "work") {
    const work = await input.works.findById(workFilter.workId);
    if (!work || work.projectId !== input.projectId || workLifecycleState(work) === "deleted") {
      throw new ProjectChatFeedWorkUnavailableError();
    }
  }
  return readFeedPage({ ...input, workFilter });
}

/** The writer's chat search across a Space, as an agent of theirs runs it. */
export function searchProjectChats(input: {
  repository: Pick<ProjectChatFeedRepository, "queryPage">;
  projectId: string;
  userId: string;
  search: string;
  cursor?: string | null;
}): Promise<ProjectChatFeedPage> {
  return readFeedPage({ ...input, workFilter: { kind: "all" } });
}

function readFeedPage(input: {
  repository: Pick<ProjectChatFeedRepository, "queryPage">;
  projectId: string;
  userId: string;
  cursor?: string | null;
  search?: string | null;
  workFilter: ChatWorkFilter;
  pinnedFirst?: boolean;
}): Promise<ProjectChatFeedPage> {
  const search = input.search?.trim().slice(0, MAX_SEARCH_LENGTH) || null;
  const pinnedFirst = input.pinnedFirst ?? false;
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
        workFilter: input.workFilter,
        pinnedFirst,
        search,
      }),
  });
}
