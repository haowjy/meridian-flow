import { create } from "zustand";

import type { TreeTab } from "@/client/project-shell/store";

type SidebarTabs = {
  asked: { source: TreeTab } | null;
  reveal: (source: TreeTab) => void;
  settle: () => void;
};

export const useSidebarTabs = create<SidebarTabs>((set) => ({
  asked: null,
  reveal: (source) => set({ asked: { source } }),
  settle: () => set({ asked: null }),
}));
