import { t } from "@lingui/core/macro";
import type {
  CommandDriver,
  CommandKind,
  CommandRecord,
  HttpRequest,
} from "@meridian/command-driver";
import { type DraftId, newDraftId, type WorkId } from "@meridian/contracts";
import type {
  DraftCommandResult,
  SetChatDraftResult,
  WorkDraft,
  WorkDraftsResponse,
} from "@meridian/contracts/drafts";
import type { ThreadListItem } from "@meridian/contracts/protocol";
import { type Work, type WorksSnapshot, writeTargetAfterWorkMove } from "@meridian/contracts/works";
import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { useAccountEpochSignal } from "@/client/account/account-context";
import { listWorkDrafts } from "@/client/api/drafts-api";
import type { CommandDomain } from "@/client/commands/driver-context";
import { useCommandDriver, useCommands } from "@/client/commands/driver-context";
import { submitCommand } from "@/client/commands/submit";
import { notifyFailure } from "@/components/app/failure-toast";
import { HINT_BACKED_QUERY } from "./AppQueryProvider";
import { projectQueryKeys } from "./project-query-keys";
import { projectReadEnabled } from "./project-read-gate";
import { invalidateThreadProjectionDependencies } from "./thread-invalidation";
import { threadQueryKeys } from "./thread-query-keys";
import { patchThreadWorkBinding } from "./thread-work-binding-cache";
import { refreshDraftReads } from "./useOwnerDrafts";
import { rereadThenObserve } from "./when-read";

const KINDS = {
  create: "draft_create",
  delete: "draft_delete",
  restore: "draft_restore",
} as const;

type DraftCommandBody = {
  projectId: string;
  workId: string;
  draft: WorkDraft;
  undoes?: string;
};

const lane = (workId: string) => `work-drafts:${workId}`;

const CHAT_DRAFT = "chat_draft";

type ChatDraftBody =
  | {
      projectId: string;
      threadId: string;
      draftId: DraftId | null;
      create?: boolean;
      workId?: string;
      optimisticDraft?: WorkDraft;
    }
  | {
      projectId: string;
      threadId: string;
      workId: string | null;
      optimisticWorkId: string;
      workName: string;
      nextDraftId: DraftId | null;
    };

export function projectChatDraftOn<
  T extends { id: string; draftId: DraftId | null; workId: string | null },
>(records: readonly CommandRecord[], thread: T): T {
  let next = thread;
  for (const record of records) {
    if (record.kind !== CHAT_DRAFT) continue;
    if (record.state === "never" || (record.state === "done" && record.observed)) continue;
    const body = record.body as ChatDraftBody;
    if (body.threadId !== next.id) continue;
    if ("draftId" in body) {
      if (next.draftId !== body.draftId) next = { ...next, draftId: body.draftId };
    } else {
      const work = { id: body.optimisticWorkId, title: body.workName };
      next = {
        ...next,
        workId: body.optimisticWorkId,
        draftId: body.nextDraftId,
        ...("work" in next ? { work } : {}),
      };
    }
  }
  return next;
}

export function projectChatDrafts(
  records: readonly CommandRecord[],
  threads: ThreadListItem[],
): ThreadListItem[] {
  let projected = threads;
  for (const record of records) {
    if (record.kind !== CHAT_DRAFT) continue;
    if (record.state === "never" || (record.state === "done" && record.observed)) continue;
    const body = record.body as ChatDraftBody;
    if ("draftId" in body) {
      projected = projected.map((thread) =>
        thread.id === body.threadId && thread.draftId !== body.draftId
          ? { ...thread, draftId: body.draftId }
          : thread,
      );
    } else {
      const work = { id: body.optimisticWorkId, title: body.workName };
      projected = projected.map((thread) =>
        thread.id === body.threadId
          ? { ...thread, workId: body.optimisticWorkId, work, draftId: body.nextDraftId }
          : thread,
      );
    }
  }
  return projected;
}

function useSubmitChatDraft(projectId: string) {
  const client = useQueryClient();
  const driver = useCommandDriver();
  const accountSignal = useAccountEpochSignal();
  return async (input: {
    threadId: string;
    lanes: string[];
    body: ChatDraftBody;
    failureKey: string;
    failureTitle: string;
    beforeSubmit?: () => void;
    onSuccess?: (result: SetChatDraftResult) => void;
  }) => {
    if (!driver || accountSignal.aborted) return;
    input.beforeSubmit?.();
    const record = await submitCommand(driver, {
      kind: CHAT_DRAFT,
      lanes: input.lanes,
      body: input.body,
    });
    if (!record) {
      if (!accountSignal.aborted)
        invalidateThreadProjectionDependencies(client, { projectId, threadId: input.threadId });
      return;
    }
    const settled = await driver.whenSettled(record.id);
    if (accountSignal.aborted || !settled) return;
    if (settled.state === "done") {
      const result = settled.outcome?.result as SetChatDraftResult | undefined;
      if (result) input.onSuccess?.(result);
    } else if (settled.state === "never") {
      void driver.dismiss(record.id);
      const outcome = settled.outcome;
      notifyFailure({
        key: input.failureKey,
        title: input.failureTitle,
        detail:
          outcome?.status === "never" && outcome.code
            ? new Error(outcome.code)
            : new Error(input.failureTitle),
      });
    }
  };
}

/**
 * Sets one chat's write target (`null` = Auto-apply, `DraftId` = Draft N, or `create: true`
 * for `+ New draft`). Shares the Work's draft lane when inside a Work so target picks and
 * `+ New draft` serialize against draft creation/deletion/restore.
 */
export function useSetChatWriteTarget(projectId: string, workId: string | null) {
  const client = useQueryClient();
  const submit = useSubmitChatDraft(projectId);
  return (
    thread: { id: string },
    target:
      | { draftId: DraftId | null; create?: false }
      | { create: true; name?: string | null; drafts?: readonly WorkDraft[] | null },
  ) => {
    if (target.create) {
      if (!workId) return;
      const draftId = newDraftId();
      const number = Math.max(0, ...(target.drafts ?? []).map((draft) => draft.number)) + 1;
      const optimisticDraft: WorkDraft = {
        id: draftId,
        workId: workId as WorkId,
        number,
        name: target.name ?? null,
        pendingDocumentCount: 0,
        pendingFolderCount: 0,
        createdAt: new Date().toISOString(),
      };
      client.setQueryData(projectQueryKeys.drafts(projectId, draftId), {
        items: [],
        folders: [],
        lists: [],
        readAt: Date.now(),
      });
      void submit({
        threadId: thread.id,
        lanes: [`chat-draft:${thread.id}`, lane(workId)],
        body: {
          projectId,
          threadId: thread.id,
          draftId,
          create: true,
          workId,
          optimisticDraft,
        },
        failureKey: `chat-draft:${thread.id}`,
        failureTitle: t`Couldn't create draft`,
      });
      return;
    }
    void submit({
      threadId: thread.id,
      lanes: workId ? [`chat-draft:${thread.id}`, lane(workId)] : [`chat-draft:${thread.id}`],
      body: { projectId, threadId: thread.id, draftId: target.draftId },
      failureKey: `chat-draft:${thread.id}`,
      failureTitle: t`Couldn't change write target`,
    });
  };
}

export function useSetChatDraft(projectId: string, workId: string) {
  const setTarget = useSetChatWriteTarget(projectId, workId);
  return (thread: { id: string }, draftId: DraftId | null) => setTarget(thread, { draftId });
}

/**
 * Moves a chat to another Work (or No Work) through the durable `PUT /threads/:id/draft` command.
 * Shares the target Work's lane so a move into an unsettled optimistic Work waits for creation.
 */
export function useSetChatWork(
  projectId: string,
  threadId: string,
  current?: { workId: string | null; draftId: DraftId | null },
) {
  const client = useQueryClient();
  const accountSignal = useAccountEpochSignal();
  const submit = useSubmitChatDraft(projectId);
  return (
    target: Pick<Work, "id" | "name"> & { isNoWork?: boolean },
    onSuccess?: (result: SetChatDraftResult) => void,
  ) => {
    const nextDraftId = writeTargetAfterWorkMove({
      currentTarget: current?.draftId ?? null,
      fromWorkId: current?.workId ?? null,
      toWorkId: target.id,
    });
    void submit({
      threadId,
      lanes: target.isNoWork
        ? [`chat-draft:${threadId}`]
        : [`chat-draft:${threadId}`, `work:${target.id}`],
      body: {
        projectId,
        threadId,
        workId: target.isNoWork ? null : target.id,
        optimisticWorkId: target.id,
        workName: target.name,
        nextDraftId,
      },
      failureKey: `thread-work:${threadId}`,
      failureTitle: t`Couldn't change Work`,
      beforeSubmit: () =>
        patchThreadWorkBinding(
          client,
          { projectId, threadId, workId: target.id, title: target.name, draftId: nextDraftId },
          accountSignal,
        ),
      onSuccess,
    });
  };
}

export function workDraftsQueryOptions(projectId: string, workId: string) {
  return {
    queryKey: projectQueryKeys.workDrafts(projectId, workId),
    queryFn: () => listWorkDrafts(workId),
    ...HINT_BACKED_QUERY,
  };
}

export function cachedWorkDrafts(
  queryClient: QueryClient,
  projectId: string,
  workId: string,
): readonly WorkDraft[] | undefined {
  return queryClient.getQueryData<WorkDraftsResponse>(
    projectQueryKeys.workDrafts(projectId, workId),
  )?.drafts;
}

export function projectWorkDrafts(
  records: readonly CommandRecord[],
  workId: string,
  server: readonly WorkDraft[],
): WorkDraft[] {
  let drafts = [...server];
  for (const record of records) {
    if (record.state === "never" || (record.state === "done" && record.observed)) continue;
    if (record.kind === CHAT_DRAFT) {
      const body = record.body as ChatDraftBody;
      if ("draftId" in body && body.create && body.workId === workId && body.optimisticDraft) {
        const created =
          record.state === "done"
            ? ((record.outcome?.result as SetChatDraftResult | undefined)?.draft ??
              body.optimisticDraft)
            : body.optimisticDraft;
        drafts = drafts.filter((draft) => draft.id !== created.id);
        drafts.push(created);
      }
      continue;
    }
    if (!Object.values(KINDS).includes(record.kind as never)) continue;
    const body = record.body as DraftCommandBody;
    if (body.workId !== workId) continue;
    if (record.kind === KINDS.delete) {
      drafts = drafts.filter((draft) => draft.id !== body.draft.id);
    } else if (record.kind === KINDS.create) {
      const created =
        record.state === "done"
          ? ((record.outcome?.result as DraftCommandResult | undefined)?.draft ?? body.draft)
          : body.draft;
      drafts = drafts.filter((draft) => draft.id !== created.id);
      drafts.push(created);
    } else if (record.kind === KINDS.restore) {
      const restored =
        record.state === "done"
          ? ((record.outcome?.result as DraftCommandResult | undefined)?.draft ?? null)
          : body.undoes
            ? null
            : body.draft;
      if (restored) {
        drafts = drafts.filter((draft) => draft.id !== restored.id);
        drafts.push(restored);
      }
    }
  }
  return drafts.sort((a, b) => a.number - b.number || a.createdAt.localeCompare(b.createdAt));
}

export function draftCommandsDomain(client: QueryClient): CommandDomain {
  let bound: CommandDriver | null = null;
  const settled = (record: CommandRecord) => {
    const { projectId, workId } = record.body as DraftCommandBody;
    const since = record.settledAt ?? Date.now();
    const reads: { queryKey: readonly unknown[]; exact?: boolean }[] = [
      { queryKey: projectQueryKeys.workDrafts(projectId, workId) },
    ];
    if (record.kind === KINDS.delete || record.kind === KINDS.restore) {
      reads.push({ queryKey: projectQueryKeys.threads(projectId), exact: true });
    }
    rereadThenObserve(client, bound, (each) => each.id === record.id, reads);
    void refreshDraftReads(client, projectId, new Set([undefined]), since);
  };
  const kind = (request: (body: DraftCommandBody) => HttpRequest): CommandKind => ({
    version: 1,
    migrate: (body) => body as DraftCommandBody,
    request: (record) => request(record.body as DraftCommandBody),
    onSettled: settled,
  });
  const path = (body: DraftCommandBody, rest = "") => `/api/works/${body.workId}/drafts${rest}`;
  const chatDraft: CommandKind = {
    version: 1,
    migrate: (body) => body as ChatDraftBody,
    request: (record) => {
      const body = record.body as ChatDraftBody;
      return {
        method: "PUT",
        path: `/api/threads/${body.threadId}/draft`,
        body:
          "draftId" in body
            ? {
                draftId: body.draftId,
                ...(body.create ? { create: true, workId: body.workId } : {}),
              }
            : { workId: body.workId },
      };
    },
    onSettled: (record) => {
      const body = record.body as ChatDraftBody;
      const { projectId, threadId } = body;
      if (record.state === "never") {
        invalidateThreadProjectionDependencies(client, { projectId, threadId });
        return;
      }
      const result = record.outcome?.result as SetChatDraftResult | undefined;
      if (result && !("draftId" in body)) {
        const works = client.getQueryData<WorksSnapshot>(projectQueryKeys.works(projectId));
        const resolved =
          result.workId === null
            ? works?.noWork
            : works?.works.find((candidate) => candidate.id === result.workId);
        patchThreadWorkBinding(
          client,
          {
            projectId,
            threadId,
            workId: resolved?.id ?? result.workId,
            ...(resolved ? { title: resolved.name } : {}),
            draftId: result.draftId,
          },
          null,
        );
      }
      const reads: { queryKey: readonly unknown[]; exact?: boolean }[] = [
        { queryKey: projectQueryKeys.threads(projectId), exact: true },
        { queryKey: projectQueryKeys.chatFeed(projectId) },
        { queryKey: threadQueryKeys.snapshot(threadId), exact: true },
      ];
      if ("draftId" in body && body.create && body.workId) {
        reads.push({ queryKey: projectQueryKeys.workDrafts(projectId, body.workId) });
      }
      rereadThenObserve(client, bound, (each) => each.id === record.id, reads);
      void refreshDraftReads(
        client,
        projectId,
        new Set([undefined]),
        record.settledAt ?? Date.now(),
      );
    },
  };
  const kinds: Record<string, CommandKind> = {
    [KINDS.create]: kind((body) => ({
      method: "POST",
      path: path(body),
      body: { draftId: body.draft.id, name: body.draft.name },
    })),
    [KINDS.delete]: kind((body) => ({
      method: "DELETE",
      path: path(body, `/${body.draft.id}`),
      body: {},
    })),
    [KINDS.restore]: kind((body) => ({
      method: "POST",
      path: path(body, `/${body.draft.id}/restore`),
      body: body.undoes ? { undoes: body.undoes } : {},
    })),
    [CHAT_DRAFT]: chatDraft,
  };
  return {
    kinds,
    bind: (driver) => {
      bound = driver;
      return () => {
        if (bound === driver) bound = null;
      };
    },
  };
}

export type RestoreDraftOutcome = "restored" | "unavailable" | "failed" | "aborted";

export type WorkDraftsState = {
  drafts: readonly WorkDraft[] | null;
  create: (name?: string | null) => DraftId | null;
  remove: (draft: WorkDraft) => Promise<string | null>;
  restore: (draft: WorkDraft, undoes?: string) => Promise<RestoreDraftOutcome>;
};

export function useWorkDrafts(projectId: string, workId: string | null): WorkDraftsState {
  const query = useQuery({
    ...workDraftsQueryOptions(projectId, workId ?? ""),
    enabled: projectReadEnabled(Boolean(workId)),
  });
  const records = useCommands();
  const driver = useCommandDriver();
  const accountSignal = useAccountEpochSignal();
  const queryClient = useQueryClient();
  const server = query.data?.drafts;
  const drafts = useMemo(
    () => (workId && server ? projectWorkDrafts(records, workId, server) : null),
    [records, workId, server],
  );
  return useMemo(() => {
    const send = (kind: string, draft: WorkDraft, undoes?: string) => {
      if (!driver || !workId || accountSignal.aborted) return Promise.resolve(null);
      const body: DraftCommandBody = undoes
        ? { projectId, workId, draft, undoes }
        : { projectId, workId, draft };
      return submitCommand(driver, { kind, lanes: [lane(workId)], body });
    };
    return {
      drafts,
      create: (name = null) => {
        if (!driver || !workId || accountSignal.aborted) return null;
        const number = Math.max(0, ...(drafts ?? []).map((draft) => draft.number)) + 1;
        const draft: WorkDraft = {
          id: newDraftId(),
          workId: workId as WorkId,
          number,
          name: name ?? null,
          pendingDocumentCount: 0,
          pendingFolderCount: 0,
          createdAt: new Date().toISOString(),
        };
        queryClient.setQueryData(projectQueryKeys.drafts(projectId, draft.id), {
          items: [],
          folders: [],
          lists: [],
          readAt: Date.now(),
        });
        void send(KINDS.create, draft);
        return draft.id;
      },
      remove: async (draft) => (await send(KINDS.delete, draft))?.sendId ?? null,
      restore: async (draft, undoes) => {
        const record = await send(KINDS.restore, draft, undoes);
        if (accountSignal.aborted) return "aborted";
        if (!driver || !record) return "failed";
        const settled = await driver.whenSettled(record.id);
        if (accountSignal.aborted) return "aborted";
        if (!settled) return "failed";
        if (settled.state === "done") {
          const result = settled.outcome?.result as DraftCommandResult | undefined;
          return result?.draft ? "restored" : "unavailable";
        }
        if (settled.state === "never") void driver.dismiss(record.id);
        return "failed";
      },
    };
  }, [drafts, driver, accountSignal, workId, projectId, queryClient]);
}
