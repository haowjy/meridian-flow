import { create } from "zustand";

export const TREE_TABS = ["space", "attached", "home", "agents"] as const;
export type TreeTab = (typeof TREE_TABS)[number];
export type AskedSource = TreeTab | "changes";

type SidebarTabs = {
  asked: { source: AskedSource } | null;
  reveal: (source: AskedSource) => void;
  settle: () => void;
};

export const useSidebarTabs = create<SidebarTabs>((set) => ({
  asked: null,
  reveal: (source) => set({ asked: { source } }),
  settle: () => set({ asked: null }),
}));
