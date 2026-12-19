import type { ReactNode } from "react";
import { useCallback } from "react";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import { useWorks } from "@/client/query/useWorks";
import type { OwnerNames } from "@/features/chat/document-display-name";
import { OwnerNamesProvider } from "@/features/chat/owner-names";
import { mountLabel } from "@/features/project/context/context-schemes";
import { displayThreadTitle } from "@/lib/thread-title";

export function ProjectOwnerNamesProvider({
  projectId,
  workHandle,
  children,
}: {
  projectId: string;
  workHandle: string | undefined;
  children: ReactNode;
}) {
  const { works, deleted, nameOf } = useWorks(projectId);
  const { threads } = useProjectThreads(projectId);
  const { resolveMount } = useSpaceMounts(projectId);
  const names = useCallback<OwnerNames>(
    (owner) => {
      switch (owner.kind) {
        case "work":
        case "work-id": {
          const work = (works ?? [])
            .concat(deleted)
            .find((each) =>
              owner.kind === "work" ? each.handle === owner.workHandle : each.id === owner.workId,
            );
          return work ? nameOf(work) : null;
        }
        case "lineage": {
          const first = threads?.find(
            (thread) => thread.ref === owner.rootThreadRef && thread.rootThreadId === thread.id,
          );
          return first ? displayThreadTitle(first.title) : null;
        }
        case "chat": {
          const chat = threads?.find(
            (thread) => thread.ref === owner.chatRef && thread.kind !== "subagent",
          );
          return chat ? displayThreadTitle(chat.title) : null;
        }
        case "mount":
          return mountLabel(owner.alias, resolveMount);
      }
    },
    [works, deleted, nameOf, threads, resolveMount],
  );
  return (
    <OwnerNamesProvider names={names} workHandle={workHandle}>
      {children}
    </OwnerNamesProvider>
  );
}
