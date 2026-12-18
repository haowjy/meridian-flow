import { isUnownedSource } from "@meridian/contracts/protocol";
import { createContext, type ReactNode, useCallback, useContext, useMemo } from "react";
import { useAccountId } from "@/client/account/account-context";
import { ownerOfSource, type ProjectTrees, useProjectTrees } from "@/client/query/useProjectTrees";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import type { OpenDocument } from "../stores";
import { useDocumentViews } from "./document-views";
import { type Lane, type MainTabs, mainTabKey, useMainTabs } from "./main-tabs";
import { serverDocumentFromFile } from "./open-document-from-file";

export type LiveTabs = {
  lanes: MainTabs;
  project: (document: OpenDocument) => OpenDocument;
};

const LiveTabsContext = createContext<LiveTabs | null>(null);

export function LiveTabsProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  return (
    <LiveTabsContext.Provider value={useProjectLiveTabs(projectId)}>
      {children}
    </LiveTabsContext.Provider>
  );
}

export function useLiveTabs(): LiveTabs {
  const live = useContext(LiveTabsContext);
  if (!live) throw new Error("useLiveTabs needs the project's LiveTabsProvider");
  return live;
}

function currentTab(trees: ProjectTrees, tab: OpenDocument): OpenDocument | null {
  const place = trees.find(tab.documentId);
  if (!place) return null;
  return serverDocumentFromFile(place.source.scheme, place.file, ownerOfSource(place.source));
}

function useProjectLiveTabs(projectId: string): LiveTabs {
  const accountId = useAccountId();
  const lanes = useMainTabs(accountId, projectId);
  const views = useDocumentViews(accountId, projectId);
  const recorded = lanes.document.tabs;
  const trees = useProjectTrees(projectId);
  const spaceMounts = useSpaceMounts(projectId);
  const project = useCallback(
    (document: OpenDocument) => currentTab(trees, document) ?? document,
    [trees],
  );
  const tabs = useMemo(
    () =>
      recorded.flatMap((tab): Lane<"document">["tabs"][number][] => {
        const { document } = tab;
        if (document.kind === "new") return [tab];
        if (document.mountAlias) {
          return spaceMounts.isResolved && !spaceMounts.resolveMount(document.mountAlias)
            ? []
            : [tab];
        }
        if (!isUnownedSource(document.scheme)) return [tab];
        const current = currentTab(trees, document);
        if (current) return [{ ...tab, document: current }];
        return trees.isComplete && views[document.documentId]?.version !== "draft" ? [] : [tab];
      }),
    [recorded, trees, views, spaceMounts.isResolved, spaceMounts.resolveMount],
  );
  const selected = lanes.document.selected;
  const live = useMemo<Lane<"document">>(
    () => ({
      tabs,
      selected: tabs.some((tab) => mainTabKey(tab) === selected) ? selected : null,
    }),
    [tabs, selected],
  );
  const chat = lanes.chat;
  return useMemo(() => ({ lanes: { document: live, chat }, project }), [live, chat, project]);
}
