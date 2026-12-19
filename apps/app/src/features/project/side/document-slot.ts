import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  useAccountId,
  useProjectStandings,
  useShownDocuments,
} from "@/client/account/account-context";
import {
  type DraftPin,
  setDocumentView,
  useDocumentView,
} from "@/client/project-shell/document-views";
import {
  openDocumentFromFile,
  treeFileFromMountedLink,
} from "@/client/project-shell/open-document-from-file";
import {
  navigateBrowse,
  navigateDocument,
  type ShownMount,
  useLastShownDocument,
} from "@/client/project-shell/store";
import { ownerDraftsQueryOptions } from "@/client/query/useOwnerDrafts";
import { scratchListOf, useTreeList } from "@/client/query/useProjectTree";
import type { OpenDocument } from "@/client/stores";
import type { DocumentStanding } from "@/core/tree-list/standing";
import { openDocumentFromDraftGroup } from "../context/open-document-from-draft";
import { useDescribeProjectDocument } from "../context/open-project-document";
import { recentOpening } from "../context/recent-opening";
import { useRecordOpenedDocument } from "../context/use-record-opened-document";
import { useShownDraft } from "../views";
import type { Described, Describing, SideFailure } from "./side-item";

export type DocumentSlotTarget = {
  documentId: string;
  workId?: string;
  rootThreadId?: string;
  mount?: ShownMount;
};

export type DocumentSlotDraft = DraftPin & { review?: true; changeId?: string };

export type DocumentSlotState = {
  document: OpenDocument | null;
  trashedId: string | null;
  pending: boolean;
  failed: SideFailure | null;
  openDocument: (target: DocumentSlotTarget, draft?: DocumentSlotDraft) => void;
  browseFolder: (folderId: string | null) => void;
};

const OpenProjectFolderContext = createContext<((folderId: string) => void) | undefined>(undefined);

export const OpenProjectFolderProvider = OpenProjectFolderContext.Provider;

export function useOptionalOpenProjectFolder(): ((folderId: string) => void) | undefined {
  return useContext(OpenProjectFolderContext);
}

const describeKey = (
  { documentId, workId, rootThreadId, mount }: Describing,
  pin: DraftPin | undefined,
) =>
  `${documentId}|${workId ?? ""}|${rootThreadId ?? ""}|${mount ? `${mount.alias}:${mount.path}` : ""}|${pin ? `${pin.draftId}:${pin.itemKey}` : ""}`;

type Descriptions = {
  pinOf: (documentId: string) => DraftPin | undefined;
  read: (document: Describing) => Described;
  request: (documents: readonly Describing[]) => void;
};

function useDescriptions(projectId: string, documentSlot: Describing | null): Descriptions {
  const describeLive = useDescribeProjectDocument(projectId);
  const accountId = useAccountId();
  const standings = useProjectStandings();
  const queryClient = useQueryClient();
  const shownOf = useShownDraft(projectId);
  const documentId = documentSlot?.documentId ?? null;
  // shownOf reads the store without subscribing: this keeps a foreign pin's change re-rendering.
  const storedPin = useDocumentView(accountId, projectId, documentId)?.pin;
  const scratchRef = useMemo(
    () =>
      documentSlot
        ? scratchListOf({ workId: documentSlot.workId, rootThreadId: documentSlot.rootThreadId })
        : null,
    [documentSlot?.workId, documentSlot?.rootThreadId],
  );
  const scratchList = useTreeList(scratchRef);
  const scratchWaiting = Boolean(scratchRef && !scratchList.session);
  const [standingVersion, setStandingVersion] = useState(0);
  useEffect(
    () => standings.watch(projectId, () => setStandingVersion((version) => version + 1)),
    [standings, projectId],
  );
  const describeDocument = useCallback(
    async (document: Describing) => {
      if (document.mount) {
        return openDocumentFromFile(
          "space",
          treeFileFromMountedLink({
            documentId: document.documentId,
            mountAlias: document.mount.alias,
            path: document.mount.path,
            title: document.mount.title,
          }),
        );
      }
      const pin = shownOf(document.documentId);
      if (pin) {
        const drafts = await queryClient
          .fetchQuery(ownerDraftsQueryOptions(projectId, pin.draftId))
          .catch(() => null);
        const row = drafts?.items.find(
          (item) => item.itemKey === pin.itemKey && item.documentId === document.documentId,
        );
        if (row?.isNew) return openDocumentFromDraftGroup(row);
      }
      return describeLive(document.documentId, document.workId);
    },
    [describeLive, shownOf, projectId, queryClient],
  );
  const shown = useShownDocuments(projectId);
  const [answers, setAnswers] = useState<ReadonlyMap<string, OpenDocument | null | "failed">>(
    () => new Map(),
  );
  const asked = useRef(new Set<string>());
  const standingOf = (targetId: string): DocumentStanding => {
    if (scratchWaiting && targetId === documentId) return { kind: "waiting" };
    const pin = shownOf(targetId);
    return standings.standing(projectId, targetId, pin?.draftId);
  };
  const lifecycle = useRef((targetId: string) => standingOf(targetId).kind);
  lifecycle.current = (targetId: string) => standingOf(targetId).kind;
  const refused = useRef(new Map<string, string | null>());
  const store = useCallback((key: string, value: OpenDocument | null | "failed" | undefined) => {
    if (value === null) refused.current.set(key, lifecycle.current(key.split("|")[0] ?? ""));
    else refused.current.delete(key);
    setAnswers((current) => {
      const next = new Map(current);
      if (value === undefined) next.delete(key);
      else next.set(key, value);
      return next;
    });
  }, []);
  useEffect(() => {
    const mounted = new Set(shown.map((tab) => tab.documentId));
    const stale = [...asked.current].filter((key) => mounted.has(key.split("|")[0] ?? ""));
    if (stale.length === 0) return;
    for (const key of stale) {
      asked.current.delete(key);
      refused.current.delete(key);
    }
    setAnswers((current) => {
      const next = new Map(current);
      for (const key of stale) next.delete(key);
      return next;
    });
  }, [shown]);
  useEffect(() => {
    const changed = [...refused.current].filter(
      ([key, was]) => standingOf(key.split("|")[0] ?? "").kind !== was,
    );
    if (changed.length === 0) return;
    for (const [key] of changed) {
      refused.current.delete(key);
      asked.current.delete(key);
    }
    setAnswers((current) => {
      const next = new Map(current);
      for (const [key] of changed) next.delete(key);
      return next;
    });
  }, [standingVersion, scratchWaiting, shownOf, storedPin]);
  const request = useCallback(
    (documents: readonly Describing[]) => {
      for (const document of documents) {
        const key = describeKey(document, shownOf(document.documentId));
        if (asked.current.has(key)) continue;
        asked.current.add(key);
        void describeDocument(document).then(
          (tab) => store(key, tab),
          () => store(key, "failed"),
        );
      }
    },
    [describeDocument, store, shownOf],
  );
  return useMemo(
    () => ({
      pinOf: shownOf,
      read: (document) => {
        const standing = document.mount ? null : standingOf(document.documentId);
        if (standing?.kind === "in-trash") {
          return { status: "trashed", documentId: document.documentId };
        }
        const mounted = shown.find((tab) => tab.documentId === document.documentId);
        const opens = (tab: OpenDocument | null): Described => {
          if (!tab) return { status: "ready", document: null };
          if (tab.kind === "new" || tab.mountAlias) return { status: "ready", document: tab };
          const gone =
            standing?.kind === "deleted" ||
            standing?.kind === "purged" ||
            standing?.kind === "not-in-list";
          return { status: "ready", document: gone ? null : tab };
        };
        if (mounted) return opens(mounted);
        const key = describeKey(document, shownOf(document.documentId));
        const known = answers.get(key);
        if (known === undefined) return { status: "pending" };
        if (known === "failed")
          return {
            status: "failed",
            retry: () => {
              asked.current.delete(key);
              store(key, undefined);
            },
          };
        return opens(known);
      },
      request,
    }),
    [
      shown,
      answers,
      request,
      store,
      standingVersion,
      scratchWaiting,
      shownOf,
      storedPin,
      standings,
      projectId,
      documentId,
    ],
  );
}

type SettledDocumentSlot = {
  document: OpenDocument | null;
  trashedId: string | null;
};

export function useDocumentSlot(
  projectId: string,
  options?: { enabled?: boolean },
): DocumentSlotState {
  const enabled = options?.enabled ?? true;
  const accountId = useAccountId();
  const documentSlot = useLastShownDocument(accountId, projectId);
  const descriptions = useDescriptions(projectId, enabled ? documentSlot : null);

  let freshSettled: SettledDocumentSlot | null = null;
  let describing: Describing | null = null;
  let pending = false;
  let failed: SideFailure | null = null;

  if (enabled) {
    if (!documentSlot) {
      freshSettled = { document: null, trashedId: null };
    } else {
      const described = descriptions.read(documentSlot);
      if (described.status === "pending") {
        pending = true;
        describing = documentSlot;
      } else if (described.status === "failed") {
        failed = { retry: described.retry };
      } else if (described.status === "trashed") {
        freshSettled = { document: null, trashedId: described.documentId };
      } else {
        freshSettled = { document: described.document, trashedId: null };
      }
    }
  }

  const describingKey = describing
    ? describeKey(describing, descriptions.pinOf(describing.documentId))
    : null;
  useEffect(() => {
    if (describing) descriptions.request([describing]);
  }, [describingKey, descriptions.request]);

  const [kept, setKept] = useState<{ projectId: string; slot: SettledDocumentSlot } | null>(null);
  const keptSlot = kept?.projectId === projectId ? kept.slot : null;
  if (enabled && freshSettled !== null) {
    const same =
      keptSlot !== null &&
      keptSlot.document === freshSettled.document &&
      keptSlot.trashedId === freshSettled.trashedId;
    if (!same) setKept({ projectId, slot: freshSettled });
  } else if (!enabled && kept !== null) {
    setKept(null);
  }

  const current = enabled ? (freshSettled ?? keptSlot) : null;
  const document = current?.document ?? null;
  const trashedId = current?.trashedId ?? null;

  // Persist a Scratch document's owner on the slot so reload opens its list even with no Work picked.
  useEffect(() => {
    if (!enabled || !document || !documentSlot) return;
    if (document.documentId !== documentSlot.documentId) return;
    if (document.kind === "new" || document.scheme !== "scratch") return;
    const workId = document.workId;
    const rootThreadId = document.rootThreadId;
    if (
      (workId && workId !== documentSlot.workId) ||
      (rootThreadId && rootThreadId !== documentSlot.rootThreadId)
    ) {
      navigateDocument(accountId, projectId, {
        ...documentSlot,
        ...(workId ? { workId } : {}),
        ...(rootThreadId ? { rootThreadId } : {}),
      });
    }
  }, [enabled, accountId, projectId, document, documentSlot]);

  useRecordBesideDocument(projectId, enabled ? document : null);

  const openDocument = useCallback(
    (target: DocumentSlotTarget, draft?: DocumentSlotDraft) => {
      if (draft)
        setDocumentView(accountId, projectId, target.documentId, {
          pin: { draftId: draft.draftId, itemKey: draft.itemKey },
        });
      navigateDocument(accountId, projectId, {
        documentId: target.documentId,
        ...(target.workId ? { workId: target.workId } : {}),
        ...(target.rootThreadId ? { rootThreadId: target.rootThreadId } : {}),
        ...(target.mount ? { mount: target.mount } : {}),
        ...(draft?.review ? { review: true as const } : {}),
        ...(draft?.review && draft.changeId ? { changeId: draft.changeId } : {}),
      });
    },
    [accountId, projectId],
  );

  const browseFolder = useCallback(
    (folderId: string | null) => {
      navigateBrowse(accountId, projectId, folderId);
    },
    [accountId, projectId],
  );

  return useMemo(
    () => ({ document, trashedId, pending, failed, openDocument, browseFolder }),
    [document, trashedId, pending, failed, openDocument, browseFolder],
  );
}

function useRecordBesideDocument(projectId: string, beside: OpenDocument | null) {
  const record = useRecordOpenedDocument();
  const recorded = useRef<string | null>(null);
  useEffect(() => {
    if (!beside) {
      recorded.current = null;
      return;
    }
    if (recorded.current === beside.documentId) return;
    const opening = recentOpening(projectId, beside, new Date().toISOString());
    if (!opening) return;
    recorded.current = beside.documentId;
    record(opening);
  }, [beside, projectId, record]);
}
