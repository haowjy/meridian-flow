import { create } from "zustand";

import type { SidebarSection, SourceView } from "@/client/project-shell/store";

type SidebarTabs = {
  asked: { source: SidebarSection; view?: SourceView; workId?: string } | null;
  /** `workId` names the Work whose Changes to open: the sidebar remembers Changes per Work. */
  reveal: (source: SidebarSection, view?: SourceView, workId?: string) => void;
  settle: () => void;
};

export const useSidebarTabs = create<SidebarTabs>((set) => ({
  asked: null,
  reveal: (source, view, workId) => set({ asked: { source, view, workId } }),
  settle: () => set({ asked: null }),
}));
