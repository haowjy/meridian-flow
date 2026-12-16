import type { Work } from "@meridian/contracts/works";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { useAccountId } from "@/client/account/account-context";
import { enterScope, followSidebarVersion } from "@/client/project-shell/document-views";
import {
  NO_SCOPE,
  type ShownWorkDraft,
  type TreeVersionChoice,
  useProjectScope,
  useShownWorkDraft,
  writeProjectScope,
  writeShownWorkDraft,
  writeTreeVersionChoice,
} from "@/client/project-shell/store";
import { useWorkDrafts, type WorkDraftsState } from "@/client/query/draft-commands";
import { useWorks } from "@/client/query/useWorks";
import { workStateIn } from "@/client/query/work-state";

export type WorkScope =
  | { status: "ready"; workId: string }
  | { status: "loading" | "error"; workId: null };

export function useWorkScopeState(projectId: string): WorkScope & { retry: () => void } {
  const accountId = useAccountId();
  const stored = useProjectScope(accountId, projectId);
  const works = useWorks(projectId);
  const noWorkId = works.noWork?.id ?? null;
  const { refetch } = works;
  const ready = works.status === "ready" || works.status === "empty";
  const known =
    stored !== NO_SCOPE &&
    (works.works?.some((work) => work.id === stored) ||
      works.deleted.some((work) => work.id === stored) ||
      works.creations.has(stored));
  return useMemo(() => {
    const scope: WorkScope =
      ready && noWorkId
        ? { status: "ready", workId: known ? stored : noWorkId }
        : { status: works.status === "error" ? "error" : "loading", workId: null };
    return { ...scope, retry: refetch };
  }, [ready, noWorkId, known, stored, works.status, refetch]);
}

export function useWorkScope(projectId: string) {
  const accountId = useAccountId();
  const queryClient = useQueryClient();
  const works = useWorks(projectId);
  const noWorkId = works.noWork?.id ?? null;
  const { workId } = useWorkScopeState(projectId);
  const setWorkId = useCallback(
    (id: string, version?: TreeVersionChoice) => {
      if (id === workId) {
        if (version) writeTreeVersionChoice(accountId, projectId, version);
        return;
      }
      const state = workStateIn(works, id);
      const work = state.kind !== "unknown" && !state.work.isNoWork ? state.work : null;
      enterScope(queryClient, accountId, projectId, work?.draftId ?? null);
      writeTreeVersionChoice(
        accountId,
        projectId,
        version ?? (work?.defaultAiWriteMode === "draft" ? "draft" : "live"),
      );
      writeProjectScope(accountId, projectId, id === noWorkId ? NO_SCOPE : id);
    },
    [queryClient, accountId, projectId, noWorkId, workId, works],
  );
  return useMemo(() => ({ workId, noWorkId, setWorkId }), [workId, noWorkId, setWorkId]);
}

export function useScopeDraftOwner(projectId: string): {
  work: Work | null;
  draftId: string;
  workDrafts: WorkDraftsState;
} {
  const accountId = useAccountId();
  const { workId } = useWorkScopeState(projectId);
  const catalog = useWorks(projectId);
  const state = workStateIn(catalog, workId);
  const work = state.kind !== "unknown" && !state.work.isNoWork ? state.work : null;
  const shown = useShownWorkDraft(accountId, projectId);
  const workDrafts = useWorkDrafts(projectId, work?.id ?? null);
  const { drafts } = workDrafts;
  const draftId =
    work &&
    shown?.workId === work.id &&
    (drafts === null || drafts.some((draft) => draft.id === shown.draftId))
      ? shown.draftId
      : (drafts?.find((draft) => draft.isDefault)?.id ??
        work?.draftId ??
        (workId ? catalog.creations.get(workId)?.work.draftId : undefined) ??
        "");
  return useMemo(() => ({ work, draftId, workDrafts }), [work, draftId, workDrafts]);
}

/** Shows one draft of a named Work in the sidebar and the documents that follow it. */
export function useShowWorkDraft(projectId: string) {
  const accountId = useAccountId();
  const queryClient = useQueryClient();
  const { work, draftId: shownId } = useScopeDraftOwner(projectId);
  return useCallback(
    (target: ShownWorkDraft) => {
      if (target.workId === work?.id && target.draftId === shownId)
        followSidebarVersion(accountId, projectId, target.draftId);
      else {
        enterScope(queryClient, accountId, projectId, target.draftId);
        writeShownWorkDraft(accountId, projectId, target);
      }
      writeTreeVersionChoice(accountId, projectId, "draft");
      writeProjectScope(accountId, projectId, target.workId);
    },
    [accountId, projectId, queryClient, work?.id, shownId],
  );
}
