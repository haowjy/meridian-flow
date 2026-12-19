import type { CatalogChannelMessage, DraftHint } from "@meridian/contracts/protocol";

export type ProjectHint = CatalogChannelMessage;

export interface ProjectWakePort {
  publish(hint: ProjectHint, privateTo?: string): void | Promise<void>;
}

/** Wakes the project's clients once the caller's transaction commits. */
export interface ProjectHintPort {
  publishDraftHints(hints: readonly DraftHint[]): void;
  /** A source of the project began, ended or was renamed, or access to it changed. */
  publishChatUploadsHint(projectId: string, privateTo?: string): void;
  /** A Work of the project was created, renamed, archived, deleted or restored, or its defaults changed. */
  publishProjectWorksHint(projectId: string): void;
  /** A Space's metadata, lifecycle (delete/restore), or membership changed. */
  publishSpacesHint(spaceId: string, userIds: readonly string[]): void;
}
