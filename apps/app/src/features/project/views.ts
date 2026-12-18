import { type DocumentId, type DraftId, draftItemKey } from "@meridian/contracts";
import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import type { DraftItem } from "@meridian/contracts/drafts";
import {
  contextOwner,
  type ProjectContextTreeScheme,
  sourceMount,
} from "@meridian/contracts/protocol";
import { createContext, useCallback, useContext, useMemo } from "react";
import { useAccountId, useProjectStandings } from "@/client/account/account-context";
import {
  type DraftPin,
  readDocumentView,
  useDocumentView,
} from "@/client/project-shell/document-views";
import { openDocumentFromFile } from "@/client/project-shell/open-document-from-file";
import { contextRouteRequest } from "@/client/project-shell/project-route";
import {
  readTreeVersionChoice,
  type TreeVersionChoice,
  useTreeVersionChoice,
} from "@/client/project-shell/store";
import { unwrapListQuery } from "@/client/query/list-query";
import { useOwnerDraftList } from "@/client/query/useOwnerDrafts";
import { type TreeViewResult, useProjectTreeView } from "@/client/query/useProjectTree";
import { useMountedTreeView, useSpaceMounts } from "@/client/query/useSpaceMounts";
import type { OpenDocument } from "@/client/stores";
import type { DocumentStanding } from "@/core/tree-list/standing";
import { type AddressedDocument, resolveRouteDocumentOwner } from "./context/route-document-owner";
import { useDocumentStanding, useStandingProjectOf } from "./context/use-document-standing";
import type { ProjectRouteIssue } from "./routing/ProjectRouteBoundary";
import { canDraftContextDocument } from "./routing/project-address";
import { useScopeDraftOwner } from "./use-work-scope";

export type DocumentPaint = {
  canSwitchVersion: boolean;
  draft: DraftPin | null;
  outOfScope: boolean;
  scopeDraftId: string | null;
};

type Rows = { status: "loading" | "ready" | "failed"; rows: readonly DraftItem[] };
const NO_ROWS: readonly DraftItem[] = [];

export function useOwnerDraftRows(projectId: string, draftId: string | null): Rows {
  const query = useOwnerDraftList(projectId, draftId ?? "", draftId !== null);
  const list = unwrapListQuery({ ...query, data: query.data?.items });
  return useMemo(
    () =>
      draftId === null || list.status === "disabled"
        ? { status: "ready", rows: NO_ROWS }
        : list.status === "error"
          ? { status: "failed", rows: NO_ROWS }
          : list.data === null
            ? { status: "loading", rows: NO_ROWS }
            : { status: "ready", rows: list.data },
    [draftId, list.status, list.data],
  );
}

export function shownDraft(input: {
  documentView: ReturnType<typeof readDocumentView>;
  scopeDraftId: string | null;
  documentId: string;
  choice: TreeVersionChoice;
  standing?: DocumentStanding;
}): DraftPin | undefined {
  const { documentView, scopeDraftId } = input;
  if (input.standing?.kind === "in-draft") {
    const { draftId } = input.standing;
    return { draftId, itemKey: draftItemKey(draftId as DraftId, input.documentId as DocumentId) };
  }
  if (documentView) return documentView.pin;
  if (!scopeDraftId || input.choice !== "draft") return undefined;
  const itemKey = draftItemKey(scopeDraftId, input.documentId as DocumentId);
  return { draftId: scopeDraftId, itemKey };
}

export function useShownDraft(
  projectId: string,
): (documentId: string, mountAlias?: string | null) => DraftPin | undefined {
  const accountId = useAccountId();
  const scopeDraftId = useScopeDraftOwner(projectId).draftId || null;
  const standings = useProjectStandings();
  const standingProjectOf = useStandingProjectOf(projectId);
  // Address arrival can set a pin in the same commit as the follow that calls this.
  const choice = useTreeVersionChoice(accountId, projectId);
  return useCallback(
    (documentId, mountAlias) => {
      const standingProjectId = standingProjectOf(mountAlias);
      return shownDraft({
        documentView: readDocumentView(accountId, projectId, documentId),
        scopeDraftId,
        documentId,
        choice: readTreeVersionChoice(accountId, projectId),
        standing: standingProjectId ? standings.standing(standingProjectId, documentId) : undefined,
      });
    },
    [accountId, projectId, scopeDraftId, choice, standings, standingProjectOf],
  );
}

export function useDocumentPaint(projectId: string, document: OpenDocument | null): DocumentPaint {
  const accountId = useAccountId();
  const documentId = document?.documentId ?? null;
  const stored = useDocumentView(accountId, projectId, documentId);
  const mountAlias = document?.kind !== "new" ? document?.mountAlias : undefined;
  const standing = useDocumentStanding(projectId, documentId, mountAlias);
  const owner = useScopeDraftOwner(projectId);
  const draftable = !!document && document.kind !== "new" && canDraftContextDocument(document);
  const canSwitchVersion = draftable && mountAlias == null;
  const scopeDraftId = draftable ? owner.draftId || null : null;
  const choice = useTreeVersionChoice(accountId, projectId);
  const pin =
    documentId && draftable
      ? shownDraft({ documentView: stored, scopeDraftId, documentId, choice, standing })
      : undefined;
  const pinOwner = pin?.draftId;
  const pinItem = pin?.itemKey;
  return useMemo((): DocumentPaint => {
    const base = { canSwitchVersion, scopeDraftId };
    if (pinOwner && pinItem)
      return {
        ...base,
        draft: { draftId: pinOwner, itemKey: pinItem },
        outOfScope: pinOwner !== scopeDraftId,
      };
    return { ...base, draft: null, outOfScope: false };
  }, [canSwitchVersion, scopeDraftId, pinOwner, pinItem]);
}

export type Item =
  | { kind: "document"; documentId: string }
  | { kind: "chat"; chatId: string | null };

export type AddressState = "pending" | "failed" | "settled";

export function addressStateOf(issue: ProjectRouteIssue | undefined): AddressState {
  return issue === "loading" ? "pending" : issue === "error" ? "failed" : "settled";
}

export type MainDocument = Readonly<{
  requested: boolean;
  scheme: ProjectContextTreeScheme | null;
  path: string | null;
  workId?: string | null;
  rootThreadId?: string | null;
  document: OpenDocument | null;
  draftOnly: boolean;
  catalogResolved: boolean;
  addressState: AddressState;
  isError: boolean;
}>;

export function resolveMainDocument(input: {
  enabled: boolean;
  scheme: ProjectContextTreeScheme | null;
  mountAlias?: string | null;
  path: string | null;
  workId: string | null;
  rootThreadId?: string | null;
  boundDocumentId?: string | null;
  addressed?: AddressedDocument | null;
  addressState?: AddressState;
  tree: TreeViewResult;
}): MainDocument {
  const base = {
    scheme: input.scheme,
    path: input.path,
    workId: input.workId ?? null,
    rootThreadId: input.rootThreadId ?? null,
  };
  const requested = input.enabled && input.scheme !== null && input.path !== null;
  if (!requested || !input.scheme || !input.path) {
    return {
      ...base,
      requested: false,
      document: null,
      draftOnly: false,
      catalogResolved: false,
      addressState: "settled",
      isError: false,
    };
  }
  const rootThreadId = input.rootThreadId ?? undefined;
  const owner = resolveRouteDocumentOwner({
    locator: contextRouteRequest({
      scheme: input.scheme,
      mountAlias: input.mountAlias ?? undefined,
      path: input.path,
      workId: input.workId,
      rootThreadId,
    }),
    boundDocumentId: input.boundDocumentId,
    tree: input.tree.tree,
    addressed: input.addressed,
  });
  const resolved =
    owner.kind === "live"
      ? openDocumentFromFile(input.scheme, owner.file, contextOwner(input.workId, rootThreadId))
      : owner.kind === "draft-only" || owner.kind === "addressed"
        ? owner.document
        : null;
  return {
    ...base,
    requested: true,
    document: resolved,
    draftOnly: owner.kind === "draft-only",
    catalogResolved: input.tree.isComplete,
    addressState: input.addressState ?? "settled",
    isError: input.tree.isError,
  };
}

export function useMainDocument(input: {
  enabled: boolean;
  projectId: string;
  scheme: ProjectContextTreeScheme | null;
  mountAlias?: string | null;
  path: string | null;
  workId: string | null;
  rootThreadId?: string | null;
  boundDocumentId: string | null;
  addressed?: AddressedDocument | null;
  addressState?: AddressState;
}): MainDocument {
  const requested = input.enabled && input.scheme !== null && input.path !== null;
  const mountAlias = input.mountAlias ?? null;
  const spaceMounts = useSpaceMounts(input.projectId, {
    enabled: requested && mountAlias !== null,
  });
  const selfPersonalMount =
    mountAlias === PERSONAL_SPACE_ALIAS &&
    spaceMounts.isResolved &&
    spaceMounts.personalMountState === "self";
  const activeMount = useMemo(
    () => spaceMounts.resolveMount(mountAlias),
    [mountAlias, spaceMounts.resolveMount],
  );
  const mountedTree = useMountedTreeView(activeMount, {
    enabled: requested && activeMount !== null,
  });
  const localTree = useProjectTreeView(input.projectId, input.scheme ?? "space", {
    enabled: requested && mountAlias === null,
    workId: input.workId,
    rootThreadId: input.rootThreadId,
  });
  const tree: TreeViewResult = mountAlias
    ? activeMount
      ? mountedTree
      : {
          tree: null,
          isComplete: !spaceMounts.isLoading && !selfPersonalMount,
          isError: spaceMounts.isError,
        }
    : localTree;
  return useMemo(
    () =>
      resolveMainDocument({
        enabled: input.enabled,
        scheme: input.scheme,
        mountAlias,
        path: input.path,
        workId: input.workId,
        rootThreadId: input.rootThreadId,
        boundDocumentId: input.boundDocumentId,
        addressed: input.addressed,
        addressState: input.addressState,
        tree,
      }),
    [
      input.boundDocumentId,
      input.addressed,
      tree,
      input.addressState,
      input.enabled,
      input.path,
      input.scheme,
      mountAlias,
      input.workId,
      input.rootThreadId,
    ],
  );
}

export type MainView = {
  item: Item | null;
  document: MainDocument;
};

const MainViewContext = createContext<MainView | null>(null);
export const MainViewProvider = MainViewContext.Provider;

export function useMainItem(): MainView {
  const main = useContext(MainViewContext);
  if (!main) throw new Error("useMainItem requires the project view");
  return main;
}

export function useOptionalMainItem(): MainView | null {
  return useContext(MainViewContext);
}
