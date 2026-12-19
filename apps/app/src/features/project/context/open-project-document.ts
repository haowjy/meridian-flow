import { t } from "@lingui/core/macro";
import {
  classifyDocumentKind,
  isReservedCommentPath,
  parseToolAddress,
  visibleMountedPath,
} from "@meridian/contracts/address";
import type { DraftItemsResponse } from "@meridian/contracts/drafts";
import type { EventRecord } from "@meridian/contracts/observability";
import {
  type ChatUploadsResult,
  type ContextOwner,
  classifyFiletype,
  entryTitle,
  type Filetype,
  isProjectContextTreeScheme,
  type ProjectContextTreeScheme,
  type ProjectMountsResponse,
  readSegment,
} from "@meridian/contracts/protocol";
import { useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  createElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAccountId, useProjectStandings } from "@/client/account/account-context";
import { type DraftPin, setDocumentView } from "@/client/project-shell/document-views";
import {
  openDocumentFromFile,
  treeFileFromChatUpload,
  treeFileFromMountedLink,
} from "@/client/project-shell/open-document-from-file";
import { contextRouteRequest } from "@/client/project-shell/project-route";
import type { ShownMount } from "@/client/project-shell/store";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { ownerDraftsQueryOptions } from "@/client/query/useOwnerDrafts";
import { ownerOfSource, useProjectTrees } from "@/client/query/useProjectTrees";
import { spaceMountsQueryOptions } from "@/client/query/useSpaceMounts";
import { projectWorkDraftFiles, type ReviewFileTarget } from "@/client/query/work-draft-files";
import {
  isEditorScheme,
  type OpenDocument,
  type OpenDocumentOutcome,
  type ServerOpenDocument,
} from "@/client/stores";
import { appendTraceEvent } from "@/client/trace-store";
import { notifyFailure } from "@/components/app/failure-toast";
import { DEBUG_FEATURE_ALLOWED } from "@/core/debug-gate";
import { claimDocumentTarget, whenEditorMounted } from "@/core/editor/reading-position-navigation";
import type { TreeFile } from "@/core/project-tree/tree-view";
import type { ProjectStandings } from "@/core/tree-list/project-standings";
import type { LinkDocumentRef } from "@/features/links";
import type { TreeLocation } from "@/lib/tree-address";
import type { PanePlace } from "../pane-place";
import type { OpenContextRoute, TrashNavigation } from "../routing/ProjectNavigationContext";
import type { CompareBase } from "../routing/project-address";
import { openDocumentFromDraftGroup } from "./open-document-from-draft";
import { UploadViewerDialog } from "./UploadViewerDialog";

export type KnownDocumentIdentity = ContextOwner & {
  scheme: ProjectContextTreeScheme;
  file: TreeFile;
};

export type MountedDocumentRef = {
  alias: string;
  path: string;
  title?: string;
  filetype?: Filetype;
  file?: { fileType: string; mimeType: string | null };
};

export type DraftItemRef = {
  draftId: string;
  itemKey: string;
  contextLocation: TreeLocation;
  documentName?: string;
  filetype?: Filetype;
  draftOnly?: boolean;
  review?: true;
  changeId?: string;
};

export type NotePopoutOpenRequest = {
  documentId: string;
  title?: string;
  from?: string;
  document?: OpenDocument;
};

export type DocumentPlacementPort = (
  item: {
    kind: "document";
    documentId: string;
    workId?: string;
    rootThreadId?: string;
    mount?: ShownMount;
  },
  draft?: DraftPin & { review?: true; changeId?: string },
) => PanePlace;

export type OpenInEditorRequest = {
  documentId: string;
  uri?: string;
  chatId?: string;
  filetype?: Filetype;
  known?: KnownDocumentIdentity;
  mount?: MountedDocumentRef;
  draftId?: string | null;
  draft?: DraftItemRef;
  workId?: string;
  focus?: true;
  /** Opens the file in the main pane compared with this base; see `features/agents/compare`. */
  compare?: CompareBase;
  to?: "main" | "editor";
  clearPageVersion?: true;
  fromDocumentId?: string;
  title?: string;
  replace?: true;
  background?: true;
  opener?: string;
  fallsBack?: true;
  signal?: AbortSignal;
};

export type OpenInEditor = (request: OpenInEditorRequest) => Promise<OpenDocumentOutcome>;

type NavigationAdapterDependencies = {
  standings: Pick<ProjectStandings, "standing" | "whenKnown">;
  openRoute: OpenContextRoute | null;
  captureNavigation?: () => () => boolean;
  openTrash(documentId: string, options: { replace?: boolean }): Promise<unknown>;
  locate(documentId: string): KnownDocumentIdentity | null;
  whenLocatable(signal: AbortSignal): Promise<void>;
  findDraftFile(
    draftId: string,
    documentId: string,
    options?: { fetchIfMissing?: boolean },
  ): Promise<ReviewFileTarget | null>;
  clearPageVersion: (documentId: string) => void;
  pinDraft: (documentId: string, pin: DraftPin) => void;
  place: () => DocumentPlacementPort | null;
  openNote: () => ((note: NotePopoutOpenRequest) => void) | null;
  viewUpload(tab: ServerOpenDocument): void;
  refused(outcome: Extract<OpenDocumentOutcome, { kind: "refused" }>, retry: () => void): void;
};

function reportDraftRouteSettlement(
  projectId: string,
  target: { draftId: string; documentId: string; itemKey: string },
  kind: "applied" | "cancelled" | "superseded" | "failed",
  attempt: number,
): void {
  if (!DEBUG_FEATURE_ALLOWED) return;
  const event: EventRecord = {
    timestamp: new Date().toISOString(),
    level: kind === "failed" ? "error" : kind === "applied" ? "info" : "warn",
    source: "project.review",
    name: "editor_review.route_settlement",
    sensitivity: "safe",
    correlation: { projectId },
    payload: {
      kind,
      attempt,
      draftId: target.draftId,
      documentId: target.documentId,
      itemKey: target.itemKey,
    },
  };
  appendTraceEvent(event);
}

export class ProjectDocumentNavigationAdapter {
  private attempt = 0;
  private current: AbortController | null = null;
  private readonly pending = new Set<AbortController>();

  constructor(private readonly dependencies: NavigationAdapterDependencies) {}

  dispose(): void {
    this.attempt += 1;
    for (const controller of this.pending) controller.abort();
    this.pending.clear();
    this.current = null;
  }

  async open(projectId: string, request: OpenInEditorRequest): Promise<OpenDocumentOutcome> {
    let outcome: OpenDocumentOutcome;
    try {
      outcome = await this.run(projectId, request);
    } catch (error) {
      reportError(error);
      outcome = { kind: "refused", reason: "lookup-failed" };
    }
    if (outcome.kind === "refused" && !request.fallsBack)
      this.dependencies.refused(outcome, () => {
        void this.open(projectId, { ...request, replace: undefined, signal: undefined });
      });
    return outcome;
  }

  private async run(projectId: string, request: OpenInEditorRequest): Promise<OpenDocumentOutcome> {
    const {
      documentId,
      uri,
      chatId,
      filetype,
      known,
      mount,
      draftId,
      draft: explicitDraft,
      workId,
      focus,
      compare,
      to,
      clearPageVersion,
      fromDocumentId,
      title,
      replace,
      background,
      opener,
      signal,
    } = request;
    if (explicitDraft && isReservedCommentPath(explicitDraft.contextLocation.path)) {
      return { kind: "cancelled" };
    }

    const navigationIsCurrent = background ? undefined : this.dependencies.captureNavigation?.();
    const token = background ? this.attempt : ++this.attempt;
    const controller = new AbortController();
    this.pending.add(controller);
    if (!background) {
      this.current?.abort();
      this.current = controller;
    }
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) controller.abort();
    const canCommit = () =>
      !controller.signal.aborted && (background ? true : token === this.attempt);
    const isCurrent = () => canCommit() && navigationIsCurrent?.() !== false;

    const sideOnly = !this.dependencies.openRoute;
    const mayPopout = to === undefined && !background;
    const mayPlaceSide = sideOnly || (to !== "main" && !background);
    const openDraft = (
      draft: DraftItemRef,
      extra?: { workId?: string; title?: string; fallbackTab?: OpenDocument },
    ) =>
      this.openDraftItem({
        projectId,
        documentId,
        draft,
        workId: extra && "workId" in extra ? extra.workId : workId,
        focus,
        replace,
        background,
        opener,
        title: extra?.title ?? title,
        fromDocumentId,
        fallbackTab: extra?.fallbackTab,
        mayPopout,
        mayPlaceSide,
        isCurrent,
        canCommit,
      });

    try {
      // 1. Identify the document.
      if (explicitDraft) return await openDraft(explicitDraft);

      if (mount) {
        const path = mount.path.replace(/^\/+/, "");
        if (!visibleMountedPath(path)) return { kind: "refused", reason: "gone" };
        const resolvedDraft = draftId
          ? await this.resolveDraftRef(draftId, documentId, { mountAliasFallback: mount.alias })
          : null;
        if (!isCurrent()) return { kind: "cancelled" };
        if (resolvedDraft) return await openDraft(resolvedDraft, { title: title ?? mount.title });
        const file = treeFileFromMountedLink({
          documentId,
          mountAlias: mount.alias,
          path,
          title: mount.title ?? title,
          filetype: mount.filetype,
          file: mount.file,
        });
        const tab = openDocumentFromFile("space", file);
        return await this.land({
          documentId,
          title: title ?? entryTitle(file),
          isNote: classifyDocumentKind(path) === "note",
          mayPopout,
          mayPlaceSide,
          fromDocumentId,
          tab,
          placement: {
            kind: "document",
            documentId,
            mount: {
              alias: mount.alias,
              path,
              ...(file.name ? { title: file.name } : {}),
              ...(file.editable ? { filetype: file.filetype } : {}),
            },
          },
          isCurrent,
          commitMain: () =>
            this.commitFile({
              projectId,
              scheme: "space",
              file,
              workId: undefined,
              focus,
              clearPageVersion,
              replace,
              background,
              opener,
              isCurrent,
              canCommit,
            }),
        });
      }

      const identified = await this.identify(projectId, {
        documentId,
        uri,
        chatId,
        filetype,
        known,
        signal: controller.signal,
        isCurrent,
      });
      if (identified.kind === "cancelled") return identified;
      // 2. Trash page, or upload viewer.
      if (identified.kind === "trashed")
        return this.openTrash(documentId, controller.signal, isCurrent, replace);
      if (identified.kind === "refused") {
        if (identified.reason === "gone" && draftId) {
          const resolvedDraft = await this.resolveDraftRef(draftId, documentId, {
            fetchIfMissing: true,
          });
          if (!isCurrent()) return { kind: "cancelled" };
          if (resolvedDraft) return await openDraft(resolvedDraft);
        }
        return identified;
      }

      const { identity } = identified;
      if (!isEditorScheme(identity.scheme)) {
        if (!isCurrent()) return { kind: "cancelled" };
        this.dependencies.viewUpload(
          openDocumentFromFile(identity.scheme, identity.file, identity),
        );
        return { kind: "committed", documentId };
      }

      // 3. Resolve draft if scoped, then land at popout, side, or main.
      const resolvedDraft =
        draftId && identity.scheme === "space"
          ? await this.resolveDraftRef(draftId, documentId)
          : null;
      if (!isCurrent()) return { kind: "cancelled" };

      const effectiveWorkId = identity.workId ?? workId;
      const owner: ContextOwner = identity.rootThreadId
        ? { rootThreadId: identity.rootThreadId }
        : { workId: effectiveWorkId ?? null };
      const tab = openDocumentFromFile(identity.scheme, identity.file, owner);

      if (resolvedDraft) {
        return await openDraft(resolvedDraft, {
          workId: effectiveWorkId,
          title: title ?? entryTitle(identity.file),
          fallbackTab: tab,
        });
      }

      const fileMount = parseToolAddress(identity.file.uri)?.mount;
      const liveMount: ShownMount | undefined =
        fileMount?.kind === "mount"
          ? {
              alias: fileMount.alias,
              path: identity.file.path.replace(/^\/+/, ""),
              ...(identity.file.name ? { title: identity.file.name } : {}),
            }
          : undefined;
      return await this.land({
        documentId,
        title: title ?? entryTitle(identity.file),
        isNote: classifyDocumentKind(identity.file.path) === "note",
        mayPopout,
        mayPlaceSide,
        fromDocumentId,
        tab,
        placement: {
          kind: "document",
          documentId,
          ...(effectiveWorkId ? { workId: effectiveWorkId } : {}),
          ...(identity.rootThreadId ? { rootThreadId: identity.rootThreadId } : {}),
          ...(liveMount ? { mount: liveMount } : {}),
        },
        isCurrent,
        commitMain: () =>
          this.commitFile({
            projectId,
            scheme: identity.scheme,
            file: identity.file,
            workId: effectiveWorkId,
            rootThreadId: identity.rootThreadId,
            focus,
            compare,
            clearPageVersion,
            replace,
            background,
            opener,
            isCurrent,
            canCommit,
          }),
      });
    } finally {
      signal?.removeEventListener("abort", abort);
      this.pending.delete(controller);
      if (this.current === controller) this.current = null;
    }
  }

  private async resolveDraftRef(
    draftId: string,
    documentId: string,
    options?: { fetchIfMissing?: boolean; mountAliasFallback?: string },
  ): Promise<DraftItemRef | null> {
    const drafted = await this.dependencies.findDraftFile(
      draftId,
      documentId,
      options?.fetchIfMissing ? { fetchIfMissing: true } : undefined,
    );
    if (!drafted?.openLocation || isReservedCommentPath(drafted.openLocation.path)) {
      return null;
    }
    return {
      draftId,
      itemKey: drafted.item.itemKey,
      contextLocation: options?.mountAliasFallback
        ? {
            ...drafted.openLocation,
            mountAlias: drafted.openLocation.mountAlias ?? options.mountAliasFallback,
          }
        : drafted.openLocation,
      documentName: drafted.documentName ?? undefined,
      ...(drafted.item.filetype ? { filetype: drafted.item.filetype } : {}),
      draftOnly: drafted.draftOnly,
    };
  }

  private async land(input: {
    documentId: string;
    title?: string;
    isNote: boolean;
    mayPopout: boolean;
    mayPlaceSide: boolean;
    fromDocumentId?: string;
    tab?: OpenDocument;
    pin?: DraftPin;
    placement: {
      kind: "document";
      documentId: string;
      workId?: string;
      rootThreadId?: string;
      mount?: ShownMount;
    };
    placementDraft?: DraftPin & { review?: true; changeId?: string };
    isCurrent: () => boolean;
    commitMain: () => Promise<OpenDocumentOutcome>;
  }): Promise<OpenDocumentOutcome> {
    if (!input.isCurrent()) return { kind: "cancelled" };

    if (input.mayPopout && input.isNote) {
      const openNote = this.dependencies.openNote();
      if (openNote) {
        if (input.pin) this.dependencies.pinDraft(input.documentId, input.pin);
        openNote({
          documentId: input.documentId,
          title: input.title,
          from: input.fromDocumentId,
          document: input.tab,
        });
        return { kind: "committed", documentId: input.documentId };
      }
    }

    if (input.mayPlaceSide) {
      const place = this.dependencies.place();
      if (place?.(input.placement, input.placementDraft) === "side") {
        return { kind: "committed", documentId: input.documentId };
      }
    }

    return input.commitMain();
  }

  private async openDraftItem(input: {
    projectId: string;
    documentId: string;
    draft: DraftItemRef;
    workId: string | undefined;
    focus?: true;
    replace?: true;
    background?: true;
    opener?: string;
    title?: string;
    fromDocumentId?: string;
    fallbackTab?: OpenDocument;
    mayPopout: boolean;
    mayPlaceSide: boolean;
    isCurrent: () => boolean;
    canCommit: () => boolean;
  }): Promise<OpenDocumentOutcome> {
    const {
      projectId,
      documentId,
      draft,
      workId,
      focus,
      replace,
      background,
      opener,
      title,
      fromDocumentId,
      fallbackTab,
      mayPopout,
      mayPlaceSide,
      isCurrent,
      canCommit,
    } = input;
    const draftMount: ShownMount | undefined = draft.contextLocation.mountAlias
      ? {
          alias: draft.contextLocation.mountAlias,
          path: draft.contextLocation.path.replace(/^\/+/, ""),
          ...((title ?? draft.documentName) ? { title: title ?? draft.documentName } : {}),
        }
      : undefined;
    const pin: DraftPin = { draftId: draft.draftId, itemKey: draft.itemKey };
    return this.land({
      documentId,
      title: title ?? draft.documentName,
      // Review items always open in the editor pane so the review bar and diff UI render.
      isNote: !draft.review && classifyDocumentKind(draft.contextLocation.path) === "note",
      mayPopout,
      mayPlaceSide,
      fromDocumentId,
      tab: openDocumentFromDraftGroup({ documentId, ...draft }) ?? fallbackTab,
      pin,
      placement: {
        kind: "document",
        documentId,
        ...(workId ? { workId } : {}),
        ...(draftMount ? { mount: draftMount } : {}),
      },
      placementDraft: {
        ...pin,
        ...(draft.review
          ? { review: draft.review, ...(draft.changeId ? { changeId: draft.changeId } : {}) }
          : {}),
      },
      isCurrent,
      commitMain: () =>
        this.commitDraft({
          projectId,
          documentId,
          draft,
          focus,
          replace,
          background,
          opener,
          isCurrent,
          canCommit,
        }),
    });
  }

  private async commitDraft(input: {
    projectId: string;
    documentId: string;
    draft: DraftItemRef;
    focus?: true;
    replace?: true;
    background?: true;
    opener?: string;
    isCurrent: () => boolean;
    canCommit: () => boolean;
  }): Promise<OpenDocumentOutcome> {
    if (!input.isCurrent()) return { kind: "cancelled" };
    const openRoute = this.dependencies.openRoute;
    if (!openRoute) throw new Error("Opening a draft requires the project route owner");
    const { projectId, documentId, draft } = input;
    const pin = () =>
      this.dependencies.pinDraft(documentId, { draftId: draft.draftId, itemKey: draft.itemKey });
    const tab = openDocumentFromDraftGroup({ documentId, ...draft });
    this.current = null;
    const releaseTarget = claimDocumentTarget(documentId);
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const result = await openRoute(
          contextRouteRequest({
            ...draft.contextLocation,
            documentId,
          }),
          {
            ...(input.replace ? { replace: true } : { replaceIfSameDocument: true }),
            document: tab ?? undefined,
            draftOnly: draft.draftOnly,
            itemKey: draft.itemKey,
            review: draft.review,
            changeId: draft.review ? draft.changeId : undefined,
            ...(input.focus ? { focus: true as const } : {}),
            ...(input.background ? { background: true as const } : {}),
            ...(input.opener ? { opener: input.opener } : {}),
            isCurrent: input.isCurrent,
            canCommit: input.canCommit,
            afterCommit: pin,
          },
        );
        reportDraftRouteSettlement(
          projectId,
          { draftId: draft.draftId, documentId, itemKey: draft.itemKey },
          result.kind,
          attempt + 1,
        );
        if (result.kind === "failed") {
          console.error("[editor-review] launch failed", result.error);
          return { kind: "cancelled" };
        }
        if (result.kind === "applied") {
          if (!input.background) {
            await whenEditorMounted(documentId, AbortSignal.timeout(5_000));
          }
          return { kind: "committed", documentId };
        }
        if (result.kind !== "superseded" || !input.canCommit()) return { kind: "cancelled" };
      }
    } catch (error) {
      console.error("[editor-review] launch failed", error);
      return { kind: "cancelled" };
    } finally {
      releaseTarget();
    }
    return { kind: "cancelled" };
  }

  private async identify(
    projectId: string,
    {
      documentId,
      uri,
      chatId,
      filetype,
      known,
      signal,
      isCurrent,
    }: Pick<OpenInEditorRequest, "documentId" | "uri" | "chatId" | "filetype" | "known"> & {
      signal: AbortSignal;
      isCurrent: () => boolean;
    },
  ): Promise<
    | { kind: "identified"; identity: KnownDocumentIdentity }
    | { kind: "trashed" }
    | { kind: "cancelled" }
    | { kind: "refused"; reason: "gone" | "lookup-failed" }
  > {
    const { standings } = this.dependencies;
    // The list's own answer first: a row the caller carries, or the views' last render, can
    // predate a delete.
    if (standings.standing(projectId, documentId).kind === "in-trash") return { kind: "trashed" };
    const placed =
      known ??
      this.dependencies.locate(documentId) ??
      uploadIdentity(documentId, uri, chatId, filetype);
    if (placed) return { kind: "identified", identity: placed };
    if (standings.standing(projectId, documentId).kind === "waiting") {
      try {
        await standings.whenKnown(projectId, documentId, { signal });
      } catch {
        return isCurrent() ? { kind: "refused", reason: "lookup-failed" } : { kind: "cancelled" };
      }
      if (!isCurrent()) return { kind: "cancelled" };
    }
    let located = this.dependencies.locate(documentId);
    if (!located && standings.standing(projectId, documentId).kind === "in-tree") {
      try {
        await this.dependencies.whenLocatable(signal);
      } catch {
        return isCurrent() ? { kind: "refused", reason: "lookup-failed" } : { kind: "cancelled" };
      }
      if (!isCurrent()) return { kind: "cancelled" };
      located = this.dependencies.locate(documentId);
    }
    if (located) return { kind: "identified", identity: located };
    switch (standings.standing(projectId, documentId).kind) {
      case "in-trash":
        return { kind: "trashed" };
      case "in-tree":
        return { kind: "refused", reason: "lookup-failed" };
      default:
        return { kind: "refused", reason: "gone" };
    }
  }

  async describe(
    projectId: string,
    documentId: string,
    workId?: string,
  ): Promise<OpenDocument | null> {
    const identified = await this.identify(projectId, {
      documentId,
      signal: new AbortController().signal,
      isCurrent: () => true,
    });
    if (identified.kind === "refused" && identified.reason === "lookup-failed")
      throw new Error("Couldn't read the document's place");
    if (identified.kind !== "identified") return null;
    const { identity } = identified;
    if (!isEditorScheme(identity.scheme)) return null;
    return openDocumentFromFile(
      identity.scheme,
      identity.file,
      identity.rootThreadId
        ? { rootThreadId: identity.rootThreadId }
        : { workId: identity.workId ?? workId ?? null },
    );
  }

  private async openTrash(
    documentId: string,
    signal: AbortSignal,
    isCurrent: () => boolean,
    replace: true | undefined,
  ): Promise<OpenDocumentOutcome> {
    if (signal.aborted) return { kind: "cancelled" };
    if (!isCurrent()) return { kind: "cancelled" };
    await this.dependencies.openTrash(documentId, { replace });
    return { kind: "trashed", documentId };
  }

  private async commitFile(input: {
    projectId: string;
    scheme: ProjectContextTreeScheme;
    file: TreeFile;
    workId: string | undefined;
    rootThreadId?: string;
    focus?: true;
    compare?: CompareBase;
    clearPageVersion?: true;
    replace?: true;
    background?: true;
    opener?: string;
    isCurrent: () => boolean;
    canCommit: () => boolean;
  }): Promise<OpenDocumentOutcome> {
    if (!input.isCurrent()) return { kind: "cancelled" };
    const owner: ContextOwner = input.rootThreadId
      ? { rootThreadId: input.rootThreadId }
      : { workId: input.workId ?? null };
    const tab = openDocumentFromFile(input.scheme, input.file, owner);
    const openRoute = this.dependencies.openRoute;
    if (!openRoute) throw new Error("Opening a project document requires the project route owner");
    this.current = null;
    const mount = parseToolAddress(input.file.uri)?.mount;
    const mountAlias = mount?.kind === "mount" ? mount.alias : undefined;
    const settlement = await openRoute(
      contextRouteRequest({
        scheme: input.scheme,
        mountAlias,
        path: input.file.path,
        workId: input.workId,
        rootThreadId: input.rootThreadId,
        documentId: input.file.documentId,
      }),
      {
        document: tab,
        ...(input.clearPageVersion
          ? {
              itemKey: null,
              afterCommit: () => this.dependencies.clearPageVersion(input.file.documentId),
            }
          : {}),
        ...(input.focus ? { focus: true as const } : {}),
        ...(input.compare ? { compare: input.compare } : {}),
        ...(input.replace ? { replace: true } : {}),
        ...(input.background ? { background: true as const } : {}),
        ...(input.opener ? { opener: input.opener } : {}),
        isCurrent: input.isCurrent,
        canCommit: input.canCommit,
      },
    );
    if (settlement.kind === "failed")
      return { kind: "refused", reason: "lookup-failed", name: input.file.name };
    return settlement.kind === "applied"
      ? { kind: "committed", documentId: input.file.documentId }
      : { kind: "cancelled" };
  }
}

type ProjectDocumentNavigationOwner = {
  projectId: string;
  adapter: ProjectDocumentNavigationAdapter;
  setPlace: (place: DocumentPlacementPort | null) => void;
  setOpenNote: (openNote: ((note: NotePopoutOpenRequest) => void) | null) => void;
};

const ProjectDocumentNavigationContext = createContext<ProjectDocumentNavigationOwner | null>(null);

export function ProjectDocumentNavigationProvider({
  projectId,
  children,
  route,
}: {
  projectId: string;
  children: ReactNode;
  route: {
    open: OpenContextRoute;
    openTrash: TrashNavigation["open"];
    capture: () => () => boolean;
  } | null;
}) {
  const accountId = useAccountId();
  const queryClient = useQueryClient();
  const openRoute = route?.open ?? null;
  const captureNavigation = route?.capture;
  const openTrash = route?.openTrash;
  const standings = useProjectStandings();
  const trees = useProjectTrees(projectId, { includeMounts: true });
  const treesRef = useRef(trees);
  treesRef.current = trees;
  const placeRef = useRef<DocumentPlacementPort | null>(null);
  const openNoteRef = useRef<((note: NotePopoutOpenRequest) => void) | null>(null);
  const locatable = useRef(new Set<() => void>());
  useEffect(() => {
    if (!trees.ready || !trees.isCurrent()) return;
    const waiting = [...locatable.current];
    locatable.current.clear();
    for (const resolve of waiting) resolve();
  }, [trees]);
  const [upload, setUpload] = useState<ServerOpenDocument | null>(null);
  const owner = useMemo<ProjectDocumentNavigationOwner>(
    () => ({
      projectId,
      setPlace: (next) => {
        placeRef.current = next;
      },
      setOpenNote: (next) => {
        openNoteRef.current = next;
      },
      adapter: new ProjectDocumentNavigationAdapter({
        standings,
        openRoute,
        captureNavigation,
        openTrash: (documentId, options) => {
          if (openTrash) return openTrash(documentId, options);
          placeRef.current?.({ kind: "document", documentId });
          return Promise.resolve();
        },
        locate: (documentId) => {
          const place = treesRef.current.find(documentId);
          if (place && isProjectContextTreeScheme(place.source.scheme))
            return {
              scheme: place.source.scheme,
              file: place.file,
              ...ownerOfSource(place.source),
            };
          for (const [queryKey, data] of queryClient.getQueriesData<ChatUploadsResult>({
            queryKey: projectQueryKeys.chatUploads(projectId),
          })) {
            const chatThreadId = typeof queryKey[3] === "string" ? queryKey[3] : undefined;
            if (!chatThreadId) continue;
            const row = data?.uploads.find((upload) => upload.documentId === documentId);
            if (!row) continue;
            const file = treeFileFromChatUpload(row, chatThreadId);
            if (file) return { scheme: "uploads", file, chatThreadId };
          }
          return null;
        },
        whenLocatable: (signal) =>
          new Promise<void>((resolve, reject) => {
            if (treesRef.current.ready && treesRef.current.isCurrent()) return resolve();
            const abort = () => {
              locatable.current.delete(located);
              reject(signal.reason);
            };
            const located = () => {
              signal.removeEventListener("abort", abort);
              resolve();
            };
            if (signal.aborted) return reject(signal.reason);
            locatable.current.add(located);
            signal.addEventListener("abort", abort, { once: true });
          }),
        findDraftFile: async (draftId, documentId, options) => {
          let data = queryClient.getQueryData<DraftItemsResponse>(
            projectQueryKeys.drafts(projectId, draftId),
          );
          if (!data && options?.fetchIfMissing) {
            data = await queryClient
              .fetchQuery(ownerDraftsQueryOptions(projectId, draftId))
              .catch(() => undefined);
          }
          const item = data?.items.find((entry) => entry.documentId === documentId);
          if (!data || !item) return null;
          const tree = { findDocument: (id: string) => treesRef.current.find(id)?.file ?? null };
          let mounts = queryClient.getQueryData<ProjectMountsResponse>(
            projectQueryKeys.mounts(projectId),
          );
          let [file] = projectWorkDraftFiles([item], data.lists, tree, mounts);
          if (
            !mounts &&
            file?.openLocation &&
            !file.openLocation.mountAlias &&
            data.lists.some((scope) => scope.listId === item.listId && scope.scope === "attached")
          ) {
            mounts = await queryClient
              .fetchQuery(spaceMountsQueryOptions(projectId))
              .catch(() => undefined);
            if (mounts) {
              [file] = projectWorkDraftFiles([item], data.lists, tree, mounts);
            }
          }
          return file ?? null;
        },
        clearPageVersion: (documentId) => setDocumentView(accountId, projectId, documentId, null),
        pinDraft: (documentId, pin) => setDocumentView(accountId, projectId, documentId, { pin }),
        place: () => placeRef.current,
        openNote: () => openNoteRef.current,
        viewUpload: setUpload,
        refused: (outcome, retry) =>
          notifyFailure({
            key: `open-document:${projectId}`,
            title: t`Couldn't open`,
            detail: outcome,
            ...(outcome.reason === "lookup-failed"
              ? { action: { label: t`Retry`, run: retry } }
              : {}),
          }),
      }),
    }),
    [accountId, queryClient, openRoute, openTrash, standings, projectId, captureNavigation],
  );
  useEffect(() => () => owner.adapter.dispose(), [owner]);

  return createElement(
    ProjectDocumentNavigationContext.Provider,
    { value: owner },
    children,
    createElement(UploadViewerDialog, {
      projectId,
      document: upload,
      onClose: () => setUpload(null),
    }),
  );
}

export function useRegisterDocumentPlacement(place: DocumentPlacementPort | null): void {
  const owner = useContext(ProjectDocumentNavigationContext);
  useLayoutEffect(() => {
    if (!owner) return;
    owner.setPlace(place);
    return () => owner.setPlace(null);
  }, [owner, place]);
}

export function useRegisterNotePopout(
  openNote: ((note: NotePopoutOpenRequest) => void) | null,
): void {
  const owner = useContext(ProjectDocumentNavigationContext);
  useLayoutEffect(() => {
    if (!owner) return;
    owner.setOpenNote(openNote);
    return () => owner.setOpenNote(null);
  }, [owner, openNote]);
}

export function openRequestFromLink(
  document: LinkDocumentRef,
  context?: {
    workId?: string | null;
    draftId?: string | null;
    mountAlias?: string | null;
    opener?: string;
    fromDocumentId?: string;
    signal?: AbortSignal;
  },
): OpenInEditorRequest {
  const mountAlias =
    document.crossSpace && "alias" in document.crossSpace
      ? document.crossSpace.alias
      : (context?.mountAlias ?? undefined);
  const mountPath =
    document.crossSpace && "alias" in document.crossSpace
      ? document.crossSpace.path
      : document.spacePath;
  const opener = document.opener ?? context?.opener;
  return {
    documentId: document.documentId,
    ...(document.review
      ? { draft: { ...document.review, draftOnly: true } }
      : mountAlias && mountPath
        ? {
            mount: {
              alias: mountAlias,
              path: mountPath,
              title: document.title,
              ...(document.filetype ? { filetype: document.filetype } : {}),
              file: document.file,
            },
          }
        : {}),
    ...(context?.draftId ? { draftId: context.draftId } : {}),
    ...(context?.workId ? { workId: context.workId } : {}),
    ...(document.focus ? { focus: true as const } : {}),
    ...(document.background ? { background: true as const } : {}),
    ...(opener ? { opener } : {}),
    ...(context?.fromDocumentId ? { fromDocumentId: context.fromDocumentId } : {}),
    ...(document.title ? { title: document.title } : {}),
    ...(context?.signal ? { signal: context.signal } : {}),
  };
}

export function useOpenInEditor(projectId: string | undefined): OpenInEditor {
  const owner = useContext(ProjectDocumentNavigationContext);

  return useCallback(
    async (request) => {
      if (!projectId || owner?.projectId !== projectId)
        return { kind: "refused", reason: "lookup-failed" };
      return owner.adapter.open(projectId, request);
    },
    [owner, projectId],
  );
}

export function useDescribeProjectDocument(
  projectId: string,
): (documentId: string, workId?: string) => Promise<OpenDocument | null> {
  const owner = useContext(ProjectDocumentNavigationContext);
  return useCallback(
    async (documentId, workId) =>
      owner?.projectId === projectId ? owner.adapter.describe(projectId, documentId, workId) : null,
    [owner, projectId],
  );
}

export function useProjectDocumentNavigationProjectId(): string | null {
  return useContext(ProjectDocumentNavigationContext)?.projectId ?? null;
}

function uploadIdentity(
  documentId: string,
  uri?: string,
  chatId?: string,
  filetype?: Filetype,
): KnownDocumentIdentity | null {
  if (!uri || !chatId) return null;
  const parsed = parseToolAddress(uri);
  if (parsed?.mount.kind !== "uploads") return null;
  const segment = parsed.path.split("/").at(-1) ?? "";
  const name = readSegment(segment).name || documentId;
  const fileType: Filetype = filetype ?? "binary";
  const classified = classifyFiletype(fileType);
  const file = treeFileFromChatUpload(
    {
      documentId,
      uri,
      name,
      fileType,
      editable: classified.kind === "tracked",
      attachedAt: "",
      chatRef: parsed.mount.chatRef ?? null,
    },
    chatId,
  );
  if (!file) return null;
  return { scheme: "uploads", file, chatThreadId: chatId };
}
