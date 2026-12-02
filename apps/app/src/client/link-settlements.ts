import { createContext, useContext } from "react";

export type ProjectLinkSettlements = {
  get(aheadId: string): string | null | undefined;
  learn(aheadId: string, documentId: string | null): void;
  successor(documentId: string): string | null | undefined;
  learnSuccessor(documentId: string, successor: string | null): void;
};

export type LinkSettlements = {
  forProject(projectId: string, epoch: number, revision: string): ProjectLinkSettlements;
};

export function createLinkSettlements(): LinkSettlements {
  const byProject = new Map<
    string,
    {
      epoch: number;
      revision: string;
      known: Map<string, string | null>;
      settlements: ProjectLinkSettlements;
    }
  >();
  return {
    forProject(projectId, epoch, revision) {
      const existing = byProject.get(projectId);
      const sameEpoch = existing?.epoch === epoch;
      if (sameEpoch && existing.revision === revision) return existing.settlements;
      const known = sameEpoch ? existing.known : new Map<string, string | null>();
      const successors = new Map<string, string | null>();
      const settlements: ProjectLinkSettlements = {
        successor: (id) => successors.get(id),
        learnSuccessor: (id, successor) => successors.set(id, successor),
        get: (aheadId) => known.get(aheadId),
        learn(aheadId, documentId) {
          if (typeof known.get(aheadId) === "string") return;
          if (documentId !== null || !known.has(aheadId)) known.set(aheadId, documentId);
        },
      };
      if (!existing || epoch >= existing.epoch)
        byProject.set(projectId, { epoch, revision, known, settlements });
      return settlements;
    },
  };
}

const LinkSettlementsContext = createContext<LinkSettlements | null>(null);

export const LinkSettlementsProvider = LinkSettlementsContext.Provider;

export function useOptionalLinkSettlements(): LinkSettlements | null {
  return useContext(LinkSettlementsContext);
}
