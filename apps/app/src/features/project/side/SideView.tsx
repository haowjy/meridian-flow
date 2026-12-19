import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAccountId } from "@/client/account/account-context";
import type { DraftPin } from "@/client/project-shell/document-views";
import {
  navigateBrowse,
  type ShownMount,
  useLastShownChat,
  writeLastShownChat,
} from "@/client/project-shell/store";
import type { OpenDocument } from "@/client/stores";
import { useRegisterDocumentPlacement } from "../context/open-project-document";
import type { PanePlace } from "../pane-place";
import { useChatNavigation } from "../routing/chat-navigation";
import type { Item } from "../views";
import { OpenProjectFolderProvider, useDocumentSlot } from "./document-slot";
import { type MainForSide, mainMode, placeIn, type SideFailure } from "./side-item";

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
  showEditorRecents: (options: { replace: boolean }) => void;
  place: Place;
};

const SideViewContext = createContext<SideView | null>(null);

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
  const mode = mainMode(main);
  const docSlot = useDocumentSlot(projectId, { enabled: mode === "chat" });

  const resolvedSide = useMemo<SideItem>(() => {
    if (mode === "document") {
      return {
        item: { kind: "chat", chatId: lastShownChatId },
        document: null,
        trashed: false,
        pending: false,
        failed: null,
      };
    }
    if (mode === "chat") {
      const item: Item | null = docSlot.document
        ? { kind: "document", documentId: docSlot.document.documentId }
        : docSlot.trashedId
          ? { kind: "document", documentId: docSlot.trashedId }
          : null;
      return {
        item,
        document: docSlot.document,
        trashed: docSlot.trashedId !== null,
        pending: docSlot.pending,
        failed: docSlot.failed,
      };
    }
    return { item: null, document: null, trashed: false, pending: true, failed: null };
  }, [mode, lastShownChatId, docSlot]);

  // Keep the previous side item visible while main is resolving its opening destination.
  const [keptDuringOpening, setKeptDuringOpening] = useState<SideItem | null>(null);
  if (mode !== null && keptDuringOpening !== resolvedSide) {
    setKeptDuringOpening(resolvedSide);
  }
  const side = useMemo<SideItem>(
    () =>
      mode === null && keptDuringOpening
        ? { ...keptDuringOpening, pending: true, failed: null }
        : resolvedSide,
    [mode, keptDuringOpening, resolvedSide],
  );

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
        docSlot.openDocument(item, draft);
      } else {
        writeLastShownChat(accountId, projectId, item.chatId);
      }
      setRevealed((count) => count + 1);
      return pane;
    },
    [accountId, projectId, docSlot.openDocument],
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
      showEditorRecents,
      place,
    }),
    [
      side,
      JSON.stringify(main),
      chatOnScreen,
      showing,
      hostChatId,
      revealed,
      showEditorRecents,
      place,
    ],
  );
  return (
    <OpenProjectFolderProvider value={openFolder}>
      <SideViewContext.Provider value={value}>{children}</SideViewContext.Provider>
    </OpenProjectFolderProvider>
  );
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
