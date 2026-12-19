import type { ProjectId } from "@meridian/contracts/runtime";
import { runAfterDrizzleCommit } from "../../shared/drizzle-transaction.js";
import type { ProjectHint, ProjectHintPort, ProjectWakePort } from "./ports/project-hints.js";

type Subscriber = {
  projectId: string;
  userId: string;
  listener: (hint: ProjectHint) => void;
};

export type ProjectWakeHub = ProjectWakePort & {
  subscribe(input: Subscriber): () => void;
  hasSubscribers(): boolean;
  publishToUser(userId: string, hintFor: (projectId: string) => ProjectHint): void;
};

export function createProjectWakeHub(): ProjectWakeHub {
  const subscribers = new Set<Subscriber>();
  const send = (subscriber: Subscriber, hint: ProjectHint) => {
    try {
      subscriber.listener(hint);
    } catch {
      // Hints contain no truth and are repaired by focus/poll acquisition.
    }
  };
  return {
    async publish(hint, privateTo) {
      if (subscribers.size === 0) return;
      for (const subscriber of subscribers) {
        if (
          hint.projectId === subscriber.projectId &&
          (!privateTo || privateTo === subscriber.userId)
        )
          send(subscriber, hint);
      }
    },
    publishToUser(userId, hintFor) {
      for (const subscriber of subscribers) {
        if (subscriber.userId === userId) send(subscriber, hintFor(subscriber.projectId));
      }
    },
    subscribe(input) {
      subscribers.add(input);
      return () => subscribers.delete(input);
    },
    hasSubscribers() {
      return subscribers.size > 0;
    },
  };
}

export function createProjectHints(
  wake: Pick<ProjectWakeHub, "publish" | "publishToUser">,
): ProjectHintPort {
  function publishLossy(hints: readonly ProjectHint[], privateTo?: string) {
    if (hints.length === 0) return;
    runAfterDrizzleCommit(async () => {
      for (const hint of hints) {
        try {
          await wake.publish(hint, privateTo);
        } catch {
          // Lossy by design.
        }
      }
    });
  }
  return {
    publishDraftHints: publishLossy,
    publishChatUploadsHint: (projectId, privateTo) =>
      publishLossy([{ type: "chat-uploads-hint", projectId }], privateTo),
    publishProjectWorksHint: (projectId) =>
      publishLossy([{ type: "project-works-hint", projectId: projectId as ProjectId }]),
    publishProjectDetailsHint: (projectId, memberUserIds) => {
      if (memberUserIds && memberUserIds.length > 0) {
        runAfterDrizzleCommit(() => {
          for (const userId of new Set(memberUserIds)) {
            wake.publishToUser(userId, (subscribedProjectId) => ({
              type: "project-details-hint",
              projectId: subscribedProjectId as ProjectId,
              changedProjectId: projectId as ProjectId,
            }));
          }
        });
        return;
      }
      publishLossy([{ type: "project-details-hint", projectId: projectId as ProjectId }]);
    },
  };
}
