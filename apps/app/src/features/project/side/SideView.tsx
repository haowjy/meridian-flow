import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useAccountId,
  useProjectStandings,
  useShownDocuments,
} from "@/client/account/account-context";
import {
  type DraftPin,
  setDocumentView,
  useDocumentView,
} from "@/client/project-shell/document-views";
import {
  openDocumentFromFile,
  treeFileFromMountedLink,
} from "@/client/project-shell/open-document-from-file";
import {
  navigateBrowse,
  navigateDocument,
  type ShownMount,
  useLastShownChat,
  useLastShownDocument,
  writeLastShownChat,
} from "@/client/project-shell/store";
import { ownerDraftsQueryOptions } from "@/client/query/useOwnerDrafts";
import { scratchListOf, useTreeList } from "@/client/query/useProjectTree";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import type { OpenDocument } from "@/client/stores";
import type { DocumentStanding } from "@/core/tree-list/standing";
import { openDocumentFromDraftGroup } from "../context/open-document-from-draft";
import {
  useDescribeProjectDocument,
  useRegisterDocumentPlacement,
} from "../context/open-project-document";
import { recentOpening } from "../context/recent-opening";
import { useRecordOpenedDocument } from "../context/use-record-opened-document";
import type { PanePlace } from "../pane-place";
import { useChatNavigation } from "../routing/chat-navigation";
import { type Item, useShownDraft } from "../views";
import {
  type Described,
  type Describing,
  fitsBeside,
  type MainForSide,
  mainMode,
  placeIn,
  resolveSide,
  type SettledSide,
  type SideFailure,
} from "./side-item";

export type SideItem = {
  item: Item | null;
  document: OpenDocument | null;
  trashed: boolean;
  pending: boolean;
  failed: SideFailure | null;
};

type SideView = {
  side: SideItem;
  main: MainForSide;
  chatOnScreen: string | null;
  /** Thread id on screen, `null` when New chat is on screen, or `undefined` when no chat is shown. */
  showingChat: string | null | undefined;
  hostChatId: string | null;
  revealed: number;
  openFolder: (folderId: string) => void;
  showEditorRecents: (options: { replace: boolean }) => void;
  place: Place;
  descriptions: Descriptions;
};

const SideViewContext = createContext<SideView | null>(null);

const describeKey = (
  { documentId, workId, rootThreadId, mount }: Describing,
  pin: DraftPin | undefined,
) =>
  `${documentId}|${workId ?? ""}|${rootThreadId ?? ""}|${mount ? `${mount.alias}:${mount.path}` : ""}|${pin ? `${pin.draftId}:${pin.itemKey}` : ""}`;

type Descriptions = {
  pinOf: (documentId: string) => DraftPin | undefined;
  read: (document: Describing) => Described;
  request: (documents: readonly Describing[]) => void;
};

function useDescriptions(projectId: string, documentSlot: Describing | null): Descriptions {
  const describeLive = useDescribeProjectDocument(projectId);
  const accountId = useAccountId();
  const standings = useProjectStandings();
  const spaceMounts = useSpaceMounts(projectId);
  const queryClient = useQueryClient();
  const shownOf = useShownDraft(projectId);
  const documentId = documentSlot?.documentId ?? null;
  // shownOf reads the store without subscribing: this keeps a foreign pin's change re-rendering.
  const storedPin = useDocumentView(accountId, projectId, documentId)?.pin;
  const scratchRef = useMemo(
    () =>
      documentSlot
        ? scratchListOf({ workId: documentSlot.workId, rootThreadId: documentSlot.rootThreadId })
        : null,
    [documentSlot?.workId, documentSlot?.rootThreadId],
  );
  const scratchList = useTreeList(scratchRef);
  const scratchWaiting = Boolean(scratchRef && !scratchList.session);
  const [standingVersion, setStandingVersion] = useState(0);
  useEffect(
    () => standings.watch(projectId, () => setStandingVersion((version) => version + 1)),
    [standings, projectId],
  );
  const describeDocument = useCallback(
    async (document: Describing) => {
      if (document.mount) {
        return openDocumentFromFile(
          "space",
          treeFileFromMountedLink({
            documentId: document.documentId,
            mountAlias: document.mount.alias,
            path: document.mount.path,
            title: document.mount.title,
          }),
        );
      }
      const pin = shownOf(document.documentId);
      if (pin) {
        const drafts = await queryClient
          .fetchQuery(ownerDraftsQueryOptions(projectId, pin.draftId))
          .catch(() => null);
        const row = drafts?.items.find(
          (item) => item.itemKey === pin.itemKey && item.documentId === document.documentId,
        );
        if (row?.isNew) return openDocumentFromDraftGroup(row);
      }
      return describeLive(document.documentId, document.workId);
    },
    [describeLive, shownOf, projectId, queryClient],
  );
  const shown = useShownDocuments(projectId);
  const [answers, setAnswers] = useState<ReadonlyMap<string, OpenDocument | null | "failed">>(
    () => new Map(),
  );
  const asked = useRef(new Set<string>());
  const standingOf = (targetId: string): DocumentStanding => {
    if (scratchWaiting && targetId === documentId) return { kind: "waiting" };
    const pin = shownOf(targetId);
    return standings.standing(projectId, targetId, pin?.draftId);
  };
  const lifecycle = useRef((targetId: string) => standingOf(targetId).kind);
  lifecycle.current = (targetId: string) => standingOf(targetId).kind;
  const refused = useRef(new Map<string, string | null>());
  const store = useCallback((key: string, value: OpenDocument | null | "failed" | undefined) => {
    if (value === null) refused.current.set(key, lifecycle.current(key.split("|")[0] ?? ""));
    else refused.current.delete(key);
    setAnswers((current) => {
      const next = new Map(current);
      if (value === undefined) next.delete(key);
      else next.set(key, value);
      return next;
    });
  }, []);
  useEffect(() => {
    const mounted = new Set(shown.map((tab) => tab.documentId));
    const stale = [...asked.current].filter((key) => mounted.has(key.split("|")[0] ?? ""));
    if (stale.length === 0) return;
    for (const key of stale) {
      asked.current.delete(key);
      refused.current.delete(key);
    }
    setAnswers((current) => {
      const next = new Map(current);
      for (const key of stale) next.delete(key);
      return next;
    });
  }, [shown]);
  useEffect(() => {
    const changed = [...refused.current].filter(
      ([key, was]) => standingOf(key.split("|")[0] ?? "").kind !== was,
    );
    if (changed.length === 0) return;
    for (const [key] of changed) {
      refused.current.delete(key);
      asked.current.delete(key);
    }
    setAnswers((current) => {
      const next = new Map(current);
      for (const [key] of changed) next.delete(key);
      return next;
    });
  }, [standingVersion, scratchWaiting, shownOf, storedPin]);
  const request = useCallback(
    (documents: readonly Describing[]) => {
      for (const document of documents) {
        const key = describeKey(document, shownOf(document.documentId));
        if (asked.current.has(key)) continue;
        asked.current.add(key);
        void describeDocument(document).then(
          (tab) => store(key, tab),
          () => store(key, "failed"),
        );
      }
    },
    [describeDocument, store, shownOf],
  );
  return useMemo(
    () => ({
      pinOf: shownOf,
      read: (document) => {
        const standing = document.mount ? null : standingOf(document.documentId);
        if (standing?.kind === "in-trash") {
          return { status: "trashed", documentId: document.documentId };
        }
        const mounted = shown.find((tab) => tab.documentId === document.documentId);
        const mountAlias =
          document.mount?.alias ??
          (mounted && mounted.kind !== "new" ? mounted.mountAlias : undefined);
        if (mountAlias) {
          if (spaceMounts.isError) {
            return { status: "failed", retry: () => void spaceMounts.refetch() };
          }
          if (!spaceMounts.isResolved) return { status: "pending" };
          if (!spaceMounts.resolveMount(mountAlias)) {
            return { status: "ready", document: null };
          }
        }
        const opens = (tab: OpenDocument | null): Described => {
          if (!tab) return { status: "ready", document: null };
          if (tab.kind === "new") return { status: "ready", document: tab };
          if (tab.mountAlias) {
            if (spaceMounts.isError) {
              return { status: "failed", retry: () => void spaceMounts.refetch() };
            }
            if (!spaceMounts.isResolved) return { status: "pending" };
            if (!spaceMounts.resolveMount(tab.mountAlias)) {
              return { status: "ready", document: null };
            }
            return { status: "ready", document: tab };
          }
          const gone =
            standing?.kind === "deleted" ||
            standing?.kind === "purged" ||
            standing?.kind === "not-in-list";
          return { status: "ready", document: gone ? null : tab };
        };
        if (mounted) return opens(mounted);
        const key = describeKey(document, shownOf(document.documentId));
        const known = answers.get(key);
        if (known === undefined) return { status: "pending" };
        if (known === "failed")
          return {
            status: "failed",
            retry: () => {
              asked.current.delete(key);
              store(key, undefined);
            },
          };
        return opens(known);
      },
      request,
    }),
    [
      shown,
      answers,
      request,
      store,
      standingVersion,
      scratchWaiting,
      shownOf,
      storedPin,
      standings,
      spaceMounts.isError,
      spaceMounts.isResolved,
      spaceMounts.resolveMount,
      spaceMounts.refetch,
      projectId,
      documentId,
    ],
  );
}

export function SideViewProvider({
  projectId,
  main,
  phone,
  onShowEditorRecents,
  children,
}: {
  projectId: string;
  main: MainForSide;
  phone: boolean;
  onShowEditorRecents: (options: { replace: boolean }) => void;
  children: ReactNode;
}) {
  const accountId = useAccountId();
  const lastShownChatId = useLastShownChat(accountId, projectId);
  const documentSlot = useLastShownDocument(accountId, projectId);
  const descriptions = useDescriptions(projectId, documentSlot);
  const resolution = resolveSide({
    main,
    chatSlot: lastShownChatId,
    documentSlot,
    describe: descriptions.read,
  });
  const describing = resolution.kind === "pending" ? resolution.describing : null;
  const describingKey = describing
    ? describeKey(describing, descriptions.pinOf(describing.documentId))
    : null;
  useEffect(() => {
    if (describing) descriptions.request([describing]);
  }, [describingKey, descriptions.request]);

  const [kept, setKept] = useState<SettledSide | null>(null);
  if (resolution.kind === "settled" && JSON.stringify(resolution.side) !== JSON.stringify(kept))
    setKept(resolution.side);
  const settled =
    resolution.kind === "settled"
      ? resolution.side
      : kept?.item && fitsBeside(kept.item, main)
        ? kept
        : null;
  const sideKey = JSON.stringify([settled, resolution.kind]);
  const failed = resolution.kind === "failed" ? resolution.failed : null;
  const side = useMemo<SideItem>(
    () => ({
      item: settled?.item ?? null,
      document: settled?.document ?? null,
      trashed: settled?.trashed ?? false,
      pending: resolution.kind === "pending",
      failed,
    }),
    [sideKey],
  );

  // Persist a Scratch document's owner on the slot so reload opens its list even with no Work picked.
  useEffect(() => {
    if (side.item?.kind !== "document" || !side.document || !documentSlot) return;
    if (side.document.documentId !== documentSlot.documentId) return;
    if (side.document.kind === "new" || side.document.scheme !== "scratch") return;
    const workId = side.document.workId;
    const rootThreadId = side.document.rootThreadId;
    if (
      (workId && workId !== documentSlot.workId) ||
      (rootThreadId && rootThreadId !== documentSlot.rootThreadId)
    ) {
      navigateDocument(accountId, projectId, {
        ...documentSlot,
        ...(workId ? { workId } : {}),
        ...(rootThreadId ? { rootThreadId } : {}),
      });
    }
  }, [accountId, projectId, side.item, side.document, documentSlot]);

  useRecordBesideDocument(projectId, side.item?.kind === "document" ? side.document : null);

  const mainChat = main.kind === "chat" ? main.chatId : null;
  const sideChat = side.item?.kind === "chat" ? side.item : null;
  const chatOnScreen = mainChat ?? (main.kind === "chat-home" ? null : (sideChat?.chatId ?? null));
  const showing: string | null | undefined =
    mainChat ?? (main.kind === "chat-home" ? null : sideChat ? sideChat.chatId : undefined);
  const [hostChatId, setHostChatId] = useState<string | null>(showing ?? lastShownChatId);
  if (showing !== undefined && showing !== hostChatId) setHostChatId(showing);

  const [revealed, setRevealed] = useState(0);
  const mainRef = useRef(main);
  mainRef.current = main;
  const onShowEditorRecentsRef = useRef(onShowEditorRecents);
  onShowEditorRecentsRef.current = onShowEditorRecents;

  const showEditorRecents = useCallback(
    (options: { replace: boolean }) => onShowEditorRecentsRef.current(options),
    [],
  );

  const openFolder = useCallback(
    (folderId: string) => {
      navigateBrowse(accountId, projectId, folderId);
      if (!phone && mainMode(mainRef.current) === "chat") {
        setRevealed((count) => count + 1);
        return;
      }
      onShowEditorRecentsRef.current({ replace: false });
    },
    [accountId, phone, projectId],
  );
  const place = useCallback<Place>(
    (item, draft) => {
      const pane = placeIn(item.kind, mainRef.current);
      if (pane === "main") return pane;
      if (item.kind === "document") {
        if (draft)
          setDocumentView(accountId, projectId, item.documentId, {
            pin: { draftId: draft.draftId, itemKey: draft.itemKey },
          });
        navigateDocument(accountId, projectId, {
          documentId: item.documentId,
          ...(item.workId ? { workId: item.workId } : {}),
          ...(item.rootThreadId ? { rootThreadId: item.rootThreadId } : {}),
          ...(item.mount ? { mount: item.mount } : {}),
          ...(draft?.review ? { review: true as const } : {}),
          ...(draft?.review && draft.changeId ? { changeId: draft.changeId } : {}),
        });
      } else writeLastShownChat(accountId, projectId, item.chatId);
      setRevealed((count) => count + 1);
      return pane;
    },
    [accountId, projectId],
  );
  useRegisterDocumentPlacement(phone ? null : place);

  const value = useMemo<SideView>(
    () => ({
      side,
      main,
      chatOnScreen,
      showingChat: showing,
      hostChatId,
      revealed,
      openFolder,
      showEditorRecents,
      place,
      descriptions,
    }),
    [
      side,
      JSON.stringify(main),
      chatOnScreen,
      showing,
      hostChatId,
      revealed,
      openFolder,
      showEditorRecents,
      place,
      descriptions,
    ],
  );
  return <SideViewContext.Provider value={value}>{children}</SideViewContext.Provider>;
}

function useRecordBesideDocument(projectId: string, beside: OpenDocument | null) {
  const record = useRecordOpenedDocument();
  const recorded = useRef<string | null>(null);
  useEffect(() => {
    if (!beside) {
      recorded.current = null;
      return;
    }
    if (recorded.current === beside.documentId) return;
    const opening = recentOpening(projectId, beside, new Date().toISOString());
    if (!opening) return;
    recorded.current = beside.documentId;
    record(opening);
  }, [beside, projectId, record]);
}

function useSideView(): SideView {
  const view = useContext(SideViewContext);
  if (!view) throw new Error("The side's state requires the project view");
  return view;
}

export function useSideItem(): SideItem {
  return useSideView().side;
}

export function useMainForSide(): MainForSide {
  return useSideView().main;
}

export function useChatOnScreen(): string | null {
  return useSideView().chatOnScreen;
}

export function useOptionalChatOnScreen(): string | null {
  return useContext(SideViewContext)?.chatOnScreen ?? null;
}

export function useOptionalShowingChat(): string | null | undefined {
  return useContext(SideViewContext)?.showingChat;
}

export function useHostChatId(): string | null {
  return useSideView().hostChatId;
}

export type PlacedItem =
  | {
      kind: "document";
      documentId: string;
      workId?: string;
      rootThreadId?: string;
      mount?: ShownMount;
    }
  | { kind: "chat"; chatId: string | null };

export type Place = (
  item: PlacedItem,
  draft?: DraftPin & { review?: true; changeId?: string },
) => PanePlace;

export function usePlace(): Place {
  return useSideView().place;
}

export function useOptionalPlace(): Place | null {
  return useContext(SideViewContext)?.place ?? null;
}

export function usePlaceChat(): (threadId: string, from: PanePlace | undefined) => void {
  const place = useSideView().place;
  const { openChat } = useChatNavigation();
  return useCallback(
    (threadId, from) => {
      if (from && place({ kind: "chat", chatId: threadId }) === "side") return;
      void openChat(threadId);
    },
    [place, openChat],
  );
}

export function useSideRevealed(): number {
  return useSideView().revealed;
}

export function useOptionalShowEditorRecents():
  | ((options: { replace: boolean }) => void)
  | undefined {
  return useContext(SideViewContext)?.showEditorRecents;
}

export function useOptionalOpenProjectFolder(): ((folderId: string) => void) | undefined {
  return useContext(SideViewContext)?.openFolder;
}
