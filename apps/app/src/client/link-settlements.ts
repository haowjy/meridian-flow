import { createContext, useContext } from "react";

export type ProjectLinkSettlements = {
  get(aheadId: string): string | null | undefined;
  learn(aheadId: string, documentId: string | null): void;
};

export type LinkSettlements = {
  forProject(projectId: string, epoch: number): ProjectLinkSettlements;
};

export function createLinkSettlements(): LinkSettlements {
  const byProject = new Map<string, { epoch: number; settlements: ProjectLinkSettlements }>();
  return {
    forProject(projectId, epoch) {
      const existing = byProject.get(projectId);
      if (existing?.epoch === epoch) return existing.settlements;
      const known = new Map<string, string | null>();
      const settlements: ProjectLinkSettlements = {
        get: (aheadId) => known.get(aheadId),
        learn(aheadId, documentId) {
          if (typeof known.get(aheadId) === "string") return;
          if (documentId !== null || !known.has(aheadId)) known.set(aheadId, documentId);
        },
      };
      if (!existing || epoch > existing.epoch) byProject.set(projectId, { epoch, settlements });
      return settlements;
    },
  };
}

const LinkSettlementsContext = createContext<LinkSettlements | null>(null);

export const LinkSettlementsProvider = LinkSettlementsContext.Provider;

export function useOptionalLinkSettlements(): LinkSettlements | null {
  return useContext(LinkSettlementsContext);
}
