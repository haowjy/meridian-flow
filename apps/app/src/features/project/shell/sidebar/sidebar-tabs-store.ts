import { create } from "zustand";

import type { SourceView, TreeTab } from "@/client/project-shell/store";

type SidebarTabs = {
  asked: { source: TreeTab; view?: SourceView } | null;
  reveal: (source: TreeTab, view?: SourceView) => void;
  settle: () => void;
};

export const useSidebarTabs = create<SidebarTabs>((set) => ({
  asked: null,
  reveal: (source, view) => set({ asked: view ? { source, view } : { source } }),
  settle: () => set({ asked: null }),
}));
