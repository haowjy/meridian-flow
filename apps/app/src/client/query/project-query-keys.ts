import type { ChatWorkFilter } from "@meridian/contracts/protocol";

export type ProjectChatFeedFilter = {
  workFilter?: ChatWorkFilter;
  search?: string | null;
  pinnedFirst?: boolean;
};

export const projectQueryKeys = {
  all: ["projects"] as const,
  list: ["projects", "list"] as const,
  detail: (projectId: string) => ["projects", "detail", projectId] as const,
  project: (projectId: string) => ["projects", projectId] as const,
  trash: (projectId: string) => ["projects", projectId, "trash"] as const,
  trashedDocument: (projectId: string, documentId: string) =>
    [...projectQueryKeys.trash(projectId), documentId] as const,
  threads: (projectId: string) => ["projects", projectId, "threads"] as const,
  works: (projectId: string) => ["projects", projectId, "works"] as const,
  chatFeed: (projectId: string) => ["projects", projectId, "chat-feed"] as const,
  chatFeedFilter: (projectId: string, filter: ProjectChatFeedFilter) =>
    [...projectQueryKeys.chatFeed(projectId), filter] as const,
  workCommands: (projectId: string) => ["projects", projectId, "work-commands"] as const,
  drafts: (projectId: string, draft: string) => ["projects", projectId, "drafts", draft] as const,
  draftsOf: (projectId: string) => ["projects", projectId, "drafts"] as const,
  workDrafts: (projectId: string, workId: string) =>
    [...projectQueryKeys.workDraftsOf(projectId), workId] as const,
  workDraftsOf: (projectId: string) => ["projects", projectId, "work-drafts"] as const,
  documentDraftHints: (projectId: string, documentId: string) =>
    ["projects", projectId, "document-draft-hints", documentId] as const,
  documentDraftHintsOf: (projectId: string) =>
    ["projects", projectId, "document-draft-hints"] as const,
  chatUploads: (projectId: string, chatId?: string) =>
    ["projects", projectId, "chat-uploads", ...(chatId === undefined ? [] : [chatId])] as const,
  agents: (projectId: string) => ["projects", projectId, "agents"] as const,
  mounts: (projectId: string) => ["projects", projectId, "mounts"] as const,
  members: (projectId: string) => ["projects", projectId, "members"] as const,
  invites: (projectId: string) => ["projects", projectId, "invites"] as const,
  outputs: (projectId: string) => ["projects", projectId, "outputs"] as const,
  outputDetail: (projectId: string, outputId: string) =>
    ["projects", projectId, "outputs", outputId] as const,
  outputSnapshots: (projectId: string, outputId: string) =>
    ["projects", projectId, "outputs", outputId, "snapshots"] as const,
  outputTokens: (projectId: string, outputId: string) =>
    ["projects", projectId, "outputs", outputId, "tokens"] as const,
  outputComments: (projectId: string, outputId: string) =>
    ["projects", projectId, "outputs", outputId, "comments"] as const,
  comments: (projectId: string) => ["projects", projectId, "comments"] as const,
  documentComments: (projectId: string, documentId: string, draftId: string | null) =>
    [...projectQueryKeys.comments(projectId), "document", documentId, draftId ?? "live"] as const,
  noteLinks: (projectId: string) => ["projects", projectId, "note-links"] as const,
  noteLinksView: (projectId: string, draftId: string | null) =>
    [...projectQueryKeys.noteLinks(projectId), draftId ?? "live"] as const,
  properties: (projectId: string) => ["projects", projectId, "properties"] as const,
  documentStats: (projectId: string) => ["projects", projectId, "document-stats"] as const,
  originals: (projectId: string) => ["projects", projectId, "originals"] as const,
};

export function projectIdOfQueryKey(queryKey: readonly unknown[]): string | null {
  const id =
    queryKey[0] === "projects"
      ? queryKey[1] === "detail"
        ? queryKey[2]
        : queryKey[1]
      : queryKey[0] === "account" &&
          (queryKey[2] === "recent-documents" ||
            (queryKey[2] === "mcp-connections" && queryKey[3] !== "account"))
        ? queryKey[3]
        : null;
  return typeof id === "string" ? id : null;
}
