import type { ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { drafts } from "@meridian/database/schema";
import { and, eq } from "drizzle-orm";
import { draftAudienceSql, draftReach, draftsIdColumn } from "../../shared/draft-owner.js";
import { currentDrizzleDb, runAfterDrizzleCommit } from "../../shared/drizzle-transaction.js";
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

export function createProjectWakeHub(db: Database): ProjectWakeHub {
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
      let reaches = (userId: string) => !privateTo || privateTo === userId;
      if ("draft" in hint && hint.draft) {
        const [draft] = await currentDrizzleDb(db)
          .select({ workId: drafts.workId, audience: draftAudienceSql(draftsIdColumn) })
          .from(drafts)
          .where(and(eq(drafts.id, hint.draft), eq(drafts.projectId, hint.projectId)));
        if (!draft || (!draft.workId && !draft.audience)) return;
        const { audience } = draft;
        if (!draft.workId && audience) reaches = (userId) => draftReach(audience, userId) !== null;
      }
      for (const subscriber of subscribers) {
        if (hint.projectId === subscriber.projectId && reaches(subscriber.userId))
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

export function createProjectHints(wake: ProjectWakePort): ProjectHintPort {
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
  };
}
