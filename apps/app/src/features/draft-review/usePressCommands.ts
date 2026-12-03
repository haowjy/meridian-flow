import { t } from "@lingui/core/macro";
import type { CommandDriver } from "@meridian/command-driver";
import {
  type DocumentId,
  type DraftId,
  parseDraftItemKey,
  type ThreadId,
  type TurnId,
  type WorkId,
} from "@meridian/contracts";
import {
  type PressAction,
  type PressResult,
  type PressScope,
  type PressUndoResult,
  pressDrafts,
  type SkippedPressList,
} from "@meridian/contracts/drafts";
import type { TreeListRef } from "@meridian/contracts/protocol";
import type { Work } from "@meridian/contracts/works";
import { useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useMemo } from "react";
import {
  useDraftCommandOwner,
  useOptionalContextRemovalCoordinator,
  useOptionalDocumentSessionRegistry,
  useOptionalPresentedDocuments,
  useOptionalTreeLists,
} from "@/client/account/account-context";
import { useCommandDriver } from "@/client/commands/driver-context";
import type { CommandOutcome, HeldNoticeRows } from "@/client/draft-commands/draft-command-owner";
import {
  listNoticeKey,
  type NoticeSurface,
  workNoticeKey,
} from "@/client/draft-commands/draft-notices";
import {
  type EditorHistory,
  EditorPressStep,
  type PressEntry,
  rememberPress,
  type Undone,
} from "@/client/draft-commands/press-history";
import {
  capturePressEdits,
  reviewPressAction,
  submitPress,
  submitPressUndo,
} from "@/client/query/press-commands";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { threadQueryKeys } from "@/client/query/thread-query-keys";
import { cachedOwnerDrafts } from "@/client/query/useOwnerDrafts";
import { documentBasename, projectWorkDraftFiles } from "@/client/query/work-draft-files";
import { notifyFailure } from "@/components/app/failure-toast";
import { useItemLauncher } from "@/features/project/review-launch";
import { skippedSpaceLabels } from "./skipped-space-labels";

type Verdict = "apply" | "discard";
type Scope = PressAction["scope"];
type TurnScope = Extract<Scope, { kind: "turn" }>;
type Placement = readonly { list: TreeListRef }[];
type Pressed = {
  commandId: string;
  drafts: readonly string[];
  took: readonly string[];
  placement: Placement;
  workChanged: boolean;
  trashed: number;
  skippedLists?: readonly SkippedPressList[];
};
type Unpressed = "failed" | "told";
type PressTarget = { action: PressAction; documents: readonly string[] | null; whole: boolean };

export type DraftItemRef = { documentId: string; itemKey: string; listId?: string };
export type WorkDraftCommands = ReturnType<typeof usePressCommands>;

function reportSkippedFailure(
  key: string,
  action: Verdict | "undo",
  skipped: readonly SkippedPressList[],
) {
  const title = {
    apply: () => t`Couldn't apply`,
    discard: () => t`Couldn't discard`,
    undo: () => t`Couldn't undo`,
  }[action]();
  const labels = skippedSpaceLabels(skipped);
  notifyFailure({
    key,
    title,
    reason: labels.length > 1 ? t`Space access changed` : labels[0],
    brief: true,
  });
}

export function usePressCommands({
  projectId,
  work,
  drafts: draftList,
  threadId = null,
  surface,
  listId = null,
  treeList = null,
}: {
  projectId: string;
  work: Work | null;
  drafts: readonly string[];
  threadId?: string | null;
  surface: Exclude<NoticeSurface["kind"], "reply">;
  listId?: string | null;
  treeList?: TreeListRef | null;
}) {
  const draftsKey = draftList.join(",");
  const owner = useDraftCommandOwner();
  const driver = useCommandDriver();
  const treeLists = useOptionalTreeLists();
  const removal = useOptionalContextRemovalCoordinator();
  const presented = useOptionalPresentedDocuments();
  const registry = useOptionalDocumentSessionRegistry();
  const { openDraftFile } = useItemLauncher();
  const queryClient = useQueryClient();
  const locked = !draftsKey || !driver;
  return useMemo(() => {
    const { notices } = owner;
    const drafts = draftsKey ? draftsKey.split(",") : [];
    const draftId = drafts[0] ?? "";
    const workWide = drafts.length > 1 && work !== null;
    const workKey = work ? workNoticeKey(work.id) : "";
    const scopedNoticeId = surface === "changes" ? listId : null;
    const keyOf = (base: string) => listNoticeKey(base, scopedNoticeId);
    const noticeOf = (scope: Scope) => {
      if (scope.kind === "work") return keyOf(workKey);
      if (scope.kind === "turn") return scope.turn;
      if (scope.kind === "draft") return keyOf(scope.draft);
      return keyOf(parseDraftItemKey(scope.item)?.draftId ?? draftId);
    };
    const rows = (scope?: Scope) =>
      [...new Set([...drafts, ...(scope ? pressDrafts(scope) : [])])].flatMap(
        (draft) => cachedOwnerDrafts(queryClient, projectId, draft) ?? [],
      );
    const nameOf = (node: string) => {
      const row = rows().find((item) => item.documentId === node);
      return row?.documentName ?? documentBasename(row?.contextLocation?.path) ?? "";
    };
    const noticeSurface = (documentId: string | null, draft: string): NoticeSurface =>
      surface === "page" && documentId
        ? { kind: "page", documentId, draftId: draft }
        : surface === "strip"
          ? { kind: "strip", threadId }
          : { kind: "changes" };
    const refresh = async (scope: Scope) => {
      if (scope.kind === "turn") {
        await queryClient.refetchQueries(
          { queryKey: threadQueryKeys.liveLineage(scope.thread, scope.turn), exact: true },
          { cancelRefetch: true },
        );
        void queryClient.invalidateQueries({ queryKey: threadQueryKeys.snapshot(scope.thread) });
        void queryClient.invalidateQueries({
          predicate: ({ queryKey }) =>
            queryKey[0] === projectQueryKeys.all[0] && queryKey[2] === "document-draft-hints",
        });
      }
      await Promise.all(
        [...new Set([...drafts, ...pressDrafts(scope)])].map((draft) =>
          queryClient.refetchQueries(
            { queryKey: projectQueryKeys.drafts(projectId, draft) },
            { cancelRefetch: false },
          ),
        ),
      );
    };
    const unpress = async (
      commandId: string,
      pressedDrafts: readonly string[],
      scope: Scope,
    ): Promise<PressUndoResult | Unpressed> => {
      if (!driver) return "failed";
      const record = await submitPressUndo(driver, pressedDrafts, {
        projectId,
        pressCommandId: commandId,
        acknowledgements: capturePressEdits(registry, projectId, pressedDrafts),
      });
      if (!record) return "told";
      const settled = await driver.whenSettled(record.id);
      await refresh(scope);
      return settled?.state === "done" && settled.outcome?.status === "done"
        ? (settled.outcome.result as PressUndoResult)
        : "failed";
    };

    const placementOf = (): Placement =>
      treeLists ? [{ list: treeList ?? { kind: "project", projectId } }] : [];

    const folderName = (node: string): string => {
      if (!treeLists) return "";
      const candidates: TreeListRef[] = [
        ...(treeList ? [treeList] : []),
        { kind: "project", projectId },
      ];
      for (const list of candidates)
        for (const draft of drafts) {
          const handle = treeLists.acquire(list);
          const name = handle.session.replay({ draft }).nodes.get(node)?.name;
          handle.release();
          if (name) return name;
        }
      return "";
    };

    const remember = (
      scope: Scope,
      verdict: PressAction["verdict"],
      pressed: Pressed,
      editor: EditorPressStep | undefined,
      where: NoticeSurface,
      dropped: () => void,
    ): PressEntry => {
      const undo = async (): Promise<Undone> => {
        const noticeKey = noticeOf(scope);
        const oldNoticeId = notices.get(noticeKey)?.id;
        const main = presented?.mainDocumentId(projectId);
        const answer = await unpress(pressed.commandId, pressed.drafts, scope);
        if (typeof answer === "string")
          return answer === "told" ? { ok: false, told: true } : { ok: false };
        const restored = new Set([...answer.documents, ...answer.tree]).size;
        if (scope.kind === "turn") {
          if (answer.skippedLists?.length)
            showReplySkip(scope, "redo", restored, answer.skippedLists);
          else notices.end(noticeKey, oldNoticeId);
        } else if (answer.skippedLists?.length) {
          if (restored === 0) {
            reportSkippedFailure(`unpress:${pressed.commandId}`, "undo", answer.skippedLists);
          } else if (notices.get(noticeKey)?.id === oldNoticeId) {
            notices.showRestored({
              projectId,
              draftId: noticeKey,
              surface: where,
              count: restored,
              documentsOnly: answer.documents.length === restored,
              skippedLists: answer.skippedLists,
            });
          }
        }
        const created = rows().find((row) => row.documentId === main && row.isNew);
        if (verdict === "apply" && created && main && answer.tree.includes(main))
          for (const file of projectWorkDraftFiles([created], null))
            openDraftFile(file, created.draftId);
        return { ok: true };
      };
      return rememberPress(owner, {
        id: pressed.commandId,
        undo,
        editor,
        dropped,
        nodes: pressed.took,
        lists: treeLists,
        placement: pressed.placement,
      });
    };

    const draftsOf = (scope: Scope) =>
      scope.kind === "turn" ? (drafts as DraftId[]) : pressDrafts(scope);

    const press = async (
      target: PressTarget,
      live: CommandDriver,
    ): Promise<Pressed | Unpressed> => {
      const { verdict, scope } = target.action;
      const pressed = draftsOf(scope);
      const acknowledgements = capturePressEdits(
        registry,
        treeList?.kind === "project" ? treeList.projectId : projectId,
        pressed,
        scope,
      );
      const placement = placementOf();
      await Promise.all(
        pressed.map((draft) =>
          queryClient.cancelQueries({ queryKey: projectQueryKeys.drafts(projectId, draft) }),
        ),
      );
      const record = await submitPress(
        live,
        {
          projectId,
          ...target.action,
          acknowledgements,
        },
        pressed,
      );
      if (!record) {
        await refresh(scope);
        return "told";
      }
      const settled = await live.whenSettled(record.id);
      await refresh(scope);
      if (settled?.state !== "done" || settled.outcome?.status !== "done") return "failed";
      const result = settled.outcome.result as PressResult;
      const took = [...new Set([...result.documents, ...result.items.map((item) => item.node)])];
      if (verdict !== "undo-reply" && took.length === 0 && result.skippedLists?.length)
        reportSkippedFailure(`press:${record.sendId}`, verdict, result.skippedLists);
      return {
        commandId: record.sendId,
        drafts: pressed,
        trashed: result.trashed?.length ?? 0,
        took,
        skippedLists: result.skippedLists,
        placement,
        workChanged: !!result.works?.length,
      };
    };

    const editorsOf = (documents: readonly string[], scope: Scope): EditorHistory[] => {
      const inScope = draftsOf(scope);
      const listed = rows(scope);
      return documents.flatMap((node) => {
        const documentId = node as DocumentId;
        const forks =
          scope.kind === "turn"
            ? inScope.map((draftId) => ({ kind: "fork", draftId, documentId }) as const)
            : listed.flatMap((item) =>
                item.documentId === node && inScope.includes(item.draftId)
                  ? [{ kind: "fork", draftId: item.draftId as DraftId, documentId } as const]
                  : [],
              );
        const rooms = [...forks, { kind: "live", documentId } as const];
        return rooms.flatMap((room) => {
          const history = registry?.openSession(room)?.history;
          return history?.open ? [history] : [];
        });
      });
    };

    const showReplySkip = (
      scope: TurnScope,
      verdict: "undo" | "redo",
      count: number,
      skippedLists: readonly SkippedPressList[],
    ) =>
      notices.showRestored({
        projectId,
        draftId: noticeOf(scope),
        surface: { kind: "reply", verdict },
        count,
        documentsOnly: false,
        skippedLists,
      });

    const run = (
      target: PressTarget,
      input: { documentId: string | null; name?: string | null },
      again?: EditorPressStep,
      heldRows?: HeldNoticeRows,
    ): Promise<CommandOutcome> => {
      const { verdict, scope } = target.action;
      const acting = draftsOf(scope);
      if (!driver || (scope.kind !== "turn" && acting.length === 0) || !acting.every(Boolean))
        return Promise.resolve("blocked");
      for (const key of [...drafts, ...(workWide ? [workKey] : [])]) notices.end(keyOf(key));
      const noticeKey = noticeOf(scope);
      if (scope.kind === "turn") notices.end(noticeKey);
      const editor =
        again ??
        new EditorPressStep(
          editorsOf(target.documents ?? rows(scope).map((row) => row.documentId), scope),
          (step) => run(target, input, step, heldRows),
        );
      let entry: PressEntry | null = null;
      const names = new Map(rows(scope).map((row) => [row.documentId, nameOf(row.documentId)]));
      const named = (node: string) => names.get(node) ?? folderName(node);
      if (verdict === "discard" && target.whole) {
        const taken = target.documents && new Set(target.documents);
        const created = rows().flatMap((row) =>
          row.isNew && (!taken || taken.has(row.documentId)) ? [row.documentId] : [],
        );
        if (created.length > 0) removal?.beginOwnRemoval(projectId, created);
      }
      const outcome = press(target, driver).then((pressed): CommandOutcome => {
        if (typeof pressed === "string") return "blocked";
        const changed = pressed.took;
        if (scope.kind === "turn" && pressed.skippedLists?.length)
          showReplySkip(scope, "undo", changed.length, pressed.skippedLists);
        if (!changed.length && !pressed.workChanged) return "settled";
        const where = noticeSurface(input.documentId, noticeKey);
        let shown: number | null = null;
        const step = remember(scope, verdict, pressed, editor, where, () => {
          if (shown !== null) notices.end(noticeKey, shown);
        });
        entry = step;
        if (verdict === "undo-reply") return "done";
        if (verdict === "apply")
          shown = notices.showApplied({
            projectId,
            draftId: noticeKey,
            surface: where,
            skippedLists: pressed.skippedLists,
            trashed: pressed.trashed,
            change: scope.kind === "change",
            wholeDraft: scope.kind === "draft" || scope.kind === "work",
            documents: changed.map((documentId) => ({ documentId, name: named(documentId) })),
            undo: () => void step.undo(),
          });
        else {
          const [first] = changed;
          const documentId = input.documentId ?? first ?? "";
          shown = notices.showDiscard({
            projectId,
            draftId: noticeKey,
            surface: where,
            skippedLists: pressed.skippedLists,
            scope: scope.kind === "change" ? "change" : "draft",
            name: input.name ?? named(documentId),
            count: changed.length,
            documentIds: changed,
            undo: async () => (await step.undo()).ok,
          });
        }
        if (shown !== null) owner.holdNoticeRows(noticeKey, shown, heldRows);
        return "done";
      });
      editor.pressing(outcome.then(() => entry));
      return outcome;
    };

    const draftScope: PressScope = workWide
      ? { kind: "work", work: work.id as WorkId, drafts: drafts as DraftId[] }
      : { kind: "draft", draft: draftId as DraftId };
    const pressDocument = (verdict: Verdict, item: DraftItemRef, heldRows?: HeldNoticeRows) => {
      const scope = { kind: "document" as const, item: item.itemKey };
      return run(
        {
          action: reviewPressAction(verdict, scope, item.listId ?? listId),
          documents: [item.documentId],
          whole: true,
        },
        { documentId: item.documentId },
        undefined,
        heldRows,
      );
    };
    const pressChange = (verdict: Verdict, item: DraftItemRef, change: string) => {
      const scope = { kind: "change" as const, item: item.itemKey, change };
      return run(
        {
          action: reviewPressAction(verdict, scope, item.listId ?? listId),
          documents: [item.documentId],
          whole: false,
        },
        { documentId: item.documentId },
      );
    };
    const pressDraft = (verdict: Verdict, name: string | null = null, heldRows?: HeldNoticeRows) =>
      run(
        {
          action: reviewPressAction(verdict, draftScope, listId),
          documents: null,
          whole: true,
        },
        {
          documentId: null,
          name,
        },
        undefined,
        heldRows,
      );
    const undoReply = (thread: ThreadId, turn: TurnId, documents: readonly string[]) =>
      run(
        {
          action: { verdict: "undo-reply", scope: { kind: "turn", thread, turn } },
          documents,
          whole: false,
        },
        { documentId: null },
      );
    const redoReply = (scope: TurnScope, commandId: string) => {
      const step =
        owner.press(commandId) ??
        remember(
          scope,
          "undo-reply",
          {
            commandId,
            drafts: draftsOf(scope),
            took: [],
            placement: [],
            trashed: 0,
            workChanged: false,
          },
          undefined,
          noticeSurface(null, noticeOf(scope)),
          () => {},
        );
      return step.undo(true);
    };
    return {
      projectId,
      work,
      draftId,
      drafts,
      noticeKeys: (workWide ? [workKey, ...drafts] : drafts).map(keyOf),
      listId,
      threadId,
      owner,
      dispositionLocked: locked,
      pressDocument,
      pressChange,
      pressDraft,
      undoReply,
      redoReply,
    };
  }, [
    owner,
    driver,
    registry,
    treeLists,
    removal,
    presented,
    openDraftFile,
    queryClient,
    locked,
    projectId,
    work,
    draftsKey,
    threadId,
    surface,
    listId,
    treeList,
  ]);
}

const WorkDraftCommandsContext = createContext<WorkDraftCommands | null>(null);
export const WorkDraftCommandsBoundary = WorkDraftCommandsContext.Provider;
export function useBoundWorkDraftCommands(): WorkDraftCommands {
  const commands = useContext(WorkDraftCommandsContext);
  if (!commands) throw new Error("Work commands require a WorkDraftCommandsBoundary");
  return commands;
}
