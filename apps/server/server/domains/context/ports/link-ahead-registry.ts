import type { DraftId } from "@meridian/contracts";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { TreeList } from "./tree-list-store.js";

export type AheadRegistration = AheadHolder & {
  aheadId: string;
  /** Decoded canonical Context URI of the (extension-bearing) target. */
  address: string;
  draftId?: DraftId;
  targetDocumentId?: string;
};

/**
 * Who names the address: a holder read in a project, or a home document read in none, which
 * can name only its account's home folder.
 */
export type AheadHolder = { holderProjectId: ProjectId } | { holderUserId: UserId };

export type DraftLinkChange = {
  draftId: DraftId;
  arrivals: DocumentId[];
  departed: DocumentId[];
  returnedFromLive: DocumentId[];
};

/** Which holders' index rows a registration recovery reads: one holder's. */
export type AheadRecoveryScope = { documentId: DocumentId };

/** One page of recovery, in ahead-id order, strictly after `after`. */
export type AheadRecoveryPage = { after?: string; limit: number };

/**
 * `next` is the last ahead id attempted when the page was full (more may follow), else null.
 * Attempted, not registered: a permanently failing ref is passed over, never retried in place.
 */
export type AheadRecoveryProgress = { registered: number; next: string | null };

export class UnregistrableAheadRefError extends RangeError {
  constructor(
    readonly aheadId: string,
    readonly address: string,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = "UnregistrableAheadRefError";
  }
}

export interface LinkAheadRegistry {
  /** Registers under the writing transaction's target-owner keys, settling any occupied paths. */
  register(
    registrations: readonly AheadRegistration[],
    options?: { onInvalid?: (error: Error) => void; skipRegistered?: boolean },
  ): Promise<void>;
  /** Settles refs for documents now visible in Live, under their owners' write keys. */
  settleArrivals(documentIds: readonly DocumentId[]): Promise<number>;
  settleDraftChanges(
    list: TreeList,
    changes: readonly DraftLinkChange[],
    liveArrivals: readonly DocumentId[],
  ): Promise<void>;
  /**
   * Client-minted refs (contract §11.3): registers one page of ahead ids the link index holds
   * with no registry row, each independently, in scope (everywhere when absent). Logs and skips
   * a failing ref, so one bad address never blocks the rest.
   */
  registerUnregistered(
    scope: AheadRecoveryScope | undefined,
    page: AheadRecoveryPage,
  ): Promise<AheadRecoveryProgress>;
}
