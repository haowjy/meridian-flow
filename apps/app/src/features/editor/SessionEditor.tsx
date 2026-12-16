import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { classifyDocumentKind, parseToolAddress } from "@meridian/contracts/address";
import { LORO_JOIN_ERROR } from "@meridian/contracts/protocol";
import { useQueryClient } from "@tanstack/react-query";
import type { Editor, EditorOptions } from "@tiptap/core";
import { EditorContent } from "@tiptap/react";
import {
  type ReactNode,
  type RefObject,
  type UIEventHandler,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAccountEpochSignal, useAccountId } from "@/client/account/account-context";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { useRefreshTurnCardsOnEdit } from "@/client/query/useTurnLiveLineage";
import { useWorks } from "@/client/query/useWorks";
import { ActionNotice } from "@/components/app/ActionNotice";
import { DelayedContentSkeleton } from "@/components/app/DelayedContentSkeleton";
import { useAfterPaintRelease, usePaintPending } from "@/components/app/PaintHold";
import { dropdownPanelClass } from "@/components/ui/dropdown-presentation";
import { getCommentDisplay } from "@/core/editor/comments";
import type { DocumentSession, DocumentSessionSnapshot } from "@/core/editor/document-session";
import { editorReferenceNode } from "@/core/editor/extensions/at-reference";
import {
  setInlineCommentDisplay,
  setInlineCommentRevealHandler,
} from "@/core/editor/extensions/comment-conversion";
import type { SourcePrefixFold } from "@/core/editor/extensions/source-prefix-fold";
import { imageCaretTarget, openImagePicker } from "@/core/editor/images";
import { isLinkDocumentAddress, linkAheadAddress } from "@/core/editor/links";
import { getLinkSurface } from "@/core/editor/links/editor";
import { registerLiveRangeEditor } from "@/core/editor/live-range-navigation-runtime";
import { type EditorMountIdentity, useMountedEditor } from "@/core/editor/mounted-editor";
import { holdPictureCapThroughKeyboard } from "@/core/editor/objects";
import { useReadingPosition } from "@/core/editor/use-reading-position";
import { draftTreeVersion, LIVE_VERSION } from "@/core/project-tree/tree-version";
import { useLinkableDocuments } from "@/features/links";
import { referenceDropOptions } from "@/features/project/context/entry-drag/reference-drop-options";
import { removalAnswer } from "@/features/project/context/removal-answer";
import { useDocumentStanding } from "@/features/project/context/use-document-standing";
import {
  type NoteReference,
  useRegisterPageNotes,
} from "@/features/project/note-popout/note-popout-context";
import { useOptionalPanePlace } from "@/features/project/pane-place";
import { useCoarsePointer } from "@/hooks/use-coarse-pointer";
import { focusIsFree } from "@/lib/focus-follow";
import { cn } from "@/lib/utils";
import {
  type ChapterCommentsHandle,
  ChapterCommentsSection,
  EditorCommentActionsProvider,
  EditorCommentsBar,
  EditorCommentsLayer,
  useEditorComments,
} from "./comments";
import { CommentSurfaceProvider } from "./comments/CommentSurfaceProvider";
import {
  DocumentBottomDockSlotHost,
  DocumentBottomNoticeSlotHost,
  DocumentLeadingSlotHost,
  DocumentStateSlotHost,
  DocumentSubheaderSlotHost,
  DocumentToolbarSlotHost,
  useBottomDockMounted,
  useToolbarTaken,
} from "./document-state-slot";
import { EditorChromeHost } from "./EditorChromeHost";
import { EditorSurfaceFrame } from "./EditorSurfaceFrame";
import { editorColumnFill, editorProseClass, editorProseHorizontalInset } from "./editor-column";
import { type EditorScope, EditorScopeProvider } from "./editor-scope";
import { claimEditorFocus, joinMain } from "./focus-on-open";
import { InTrashStatus } from "./InTrashStatus";
import { AiCheckStatus, FindingCardHost, ProseCheckRuntime } from "./prose-check";
import { EditorReferencesPanel } from "./references/EditorReferencesPanel";
import { useChapterReferences } from "./references/useChapterReferences";
import { useReferenceBrowserCatalog } from "./references/useReferenceBrowserCatalog";
import { SchemaNotices } from "./SchemaNotices";
import { SyncStatus } from "./SyncStatus";
import { FileDropRuntime } from "./surfaces/files";
import { ImageIngressRuntime } from "./surfaces/images";
import { ProjectLinkRuntime } from "./surfaces/link";
import { prefetchDocumentPreviewRead } from "./surfaces/link/DocumentPreviewContent";
import { documentSlashCatalog } from "./surfaces/slash";
import { DocumentToolbar } from "./surfaces/toolbar";
import { WordCount } from "./WordCount";
import "./editor.css";

export type EditorSurfaceOptions = {
  editable?: boolean;
  showToolbar?: boolean;
  showCommentsBar?: boolean;
  showWordCount?: boolean;
  active?: boolean;
  ariaLabel?: string;
  localContentReady?: boolean;
  held?: boolean;
  fold?: SourcePrefixFold | null;
  livePreview?: boolean;
  bodyStyle?: "source" | "reading" | "raw";
  paintPending?: boolean;
  lead?: ((editor: Editor, editable: boolean) => ReactNode) | null;
  extraNotices?: ((editor: Editor, editable: boolean) => ReactNode) | null;
  onEditor?: (editor: Editor | null) => void;
};

type SessionEditorProps = {
  draftId?: string | null;
  identity: EditorMountIdentity;
  session: DocumentSession;
  surfaceOptions: EditorSurfaceOptions;
  holderUri?: string | null;
  mountAlias?: string;
  focusKey?: string;
  inMain?: boolean;
};

const FIRST_PAINT_WAIT_MS = 5_000;

export function SessionEditor(props: SessionEditorProps) {
  const [snapshot, setSnapshot] = useState(() => viewOf(props.session.getSnapshot()));
  const [bindable, setBindable] = useState(false);
  const requiresFirstServerSync = !(
    props.identity.detached || props.surfaceOptions.localContentReady
  );

  useEffect(
    () =>
      props.session.subscribe((next) =>
        setSnapshot((shown) => (sameView(shown, next) ? shown : viewOf(next))),
      ),
    [props.session],
  );
  useEffect(() => {
    let active = true;
    const bind = () => {
      if (active) setBindable(true);
    };
    const timeout = setTimeout(bind, FIRST_PAINT_WAIT_MS);
    void Promise.allSettled([
      props.session.whenLocalPersistenceSynced(),
      ...(requiresFirstServerSync ? [props.session.whenSynced()] : []),
    ]).then(bind);
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [props.session, requiresFirstServerSync]);

  if (
    snapshot.connectionState?.kind === "reset" &&
    snapshot.connectionState.reason === LORO_JOIN_ERROR.DOCUMENT_SCHEMA_STALE.appCode
  ) {
    return (
      <p data-document-schema-stale>
        <Trans>This chapter is temporarily unavailable</Trans>
      </p>
    );
  }

  if (!bindable) return <PendingEditorShell {...props.surfaceOptions} />;

  return <ActiveSessionEditorView {...props} snapshot={snapshot} />;
}

type SessionView = Pick<
  DocumentSessionSnapshot,
  "status" | "connectionState" | "schemaFence" | "access" | "copyDiscarded"
>;

const viewOf = ({
  status,
  connectionState,
  schemaFence,
  access,
  copyDiscarded,
}: DocumentSessionSnapshot): SessionView => ({
  status,
  connectionState,
  schemaFence,
  access,
  copyDiscarded,
});

const sameView = (shown: SessionView, next: DocumentSessionSnapshot) =>
  shown.status === next.status &&
  shown.connectionState === next.connectionState &&
  shown.schemaFence === next.schemaFence &&
  shown.access === next.access &&
  shown.copyDiscarded === next.copyDiscarded;

type ActiveSessionEditorViewProps = SessionEditorProps & { snapshot: SessionView };

function ActiveSessionEditorView({
  identity,
  surfaceOptions,
  session,
  focusKey,
  inMain = false,
  holderUri: reviewHolderUri,
  mountAlias,
  draftId = null,
  snapshot,
}: ActiveSessionEditorViewProps) {
  const {
    editable = true,
    showToolbar = true,
    showCommentsBar = true,
    showWordCount = true,
    active: hostActive = true,
    ariaLabel,
    held = false,
    fold = null,
    livePreview = false,
    bodyStyle = "source",
    paintPending = false,
    lead = null,
    extraNotices = null,
    onEditor,
  } = surfaceOptions;
  const active = hostActive && !held;
  const accountId = useAccountId();
  const accountEpoch = useAccountEpochSignal();
  const { documentId, projectId } = identity;
  const removed =
    snapshot.connectionState?.kind === "reset" &&
    snapshot.connectionState.disposition === "removed";
  const removal = removalAnswer(
    useDocumentStanding(projectId ?? "", removed && projectId ? documentId : null),
  );
  const documentInTrash = removal?.kind === "removed" && removal.inTrash;
  const editorRef = useRef<Editor | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const chapterCommentsRef = useRef<ChapterCommentsHandle | null>(null);
  const effectiveEditableRef = useRef(true);
  const effectiveEditable =
    editable && !snapshot.schemaFence && snapshot.access !== "read" && !snapshot.copyDiscarded;
  effectiveEditableRef.current = effectiveEditable;

  const { noWork } = useWorks(projectId ?? "", { enabled: Boolean(projectId) });
  const version = draftId ? draftTreeVersion(draftId) : LIVE_VERSION;
  const holder = useProjectTrees(projectId ?? "", { version }).find(documentId);
  const holderOwner = holder?.source.list;
  const linkRootThreadId =
    holderOwner?.kind === "lineage-scratch" ? holderOwner.rootThreadId : null;
  const linkWorkId = !holderOwner
    ? null
    : linkRootThreadId
      ? (noWork?.id ?? null)
      : holderOwner.kind === "work-scratch"
        ? holderOwner.workId
        : (noWork?.id ?? null);
  const scope = useMemo<EditorScope>(
    () => ({
      projectId: projectId ?? null,
      documentId,
      workId: linkWorkId,
      rootThreadId: linkRootThreadId,
      draftId,
    }),
    [projectId, documentId, linkWorkId, linkRootThreadId, draftId],
  );

  // A fence has to withdraw the catalog, not just the surface's editability:
  // slash commands dispatch through TipTap chains, which run on a non-editable
  // editor, so a menu already open when the fence lands would still insert.
  const slashCommandCatalog = useCallback(() => {
    if (identity.schemaType !== "document" || !effectiveEditable) return null;
    return documentSlashCatalog((at) => openImagePicker(editorRef.current, { kind: "insert", at }));
  }, [effectiveEditable, identity.schemaType]);

  const linkableDocuments = useLinkableDocuments(
    active ? scope : { projectId: null, documentId: null, workId: null },
  );
  const indexedHolderUri = useMemo(
    () =>
      linkableDocuments.documents.find((document) => document.documentId === documentId)?.uri ??
      null,
    [linkableDocuments, documentId],
  );
  const holderUri = reviewHolderUri ?? indexedHolderUri ?? holder?.file.uri ?? null;
  const sharedReferenceCatalog = useReferenceBrowserCatalog({
    projectId: active ? projectId : null,
    workId: active ? scope.workId : null,
    label: t`Reference a file`,
    rootThreadId: active ? scope.rootThreadId : null,
    documentId,
  });
  const occupied = useMemo(
    () => new Set(linkableDocuments.documents.map((document) => document.uri)),
    [linkableDocuments],
  );
  const linkAhead = useCallback(
    (name: string, folders?: readonly string[]) => {
      const uri = linkAheadAddress(holderUri, name, folders);
      return uri && !occupied.has(uri) ? { uri } : null;
    },
    [holderUri, occupied],
  );
  const atReferenceCatalog = useCallback(() => {
    if (identity.schemaType !== "document" || !effectiveEditable || !sharedReferenceCatalog)
      return null;
    return {
      ...sharedReferenceCatalog,
      referenceNode: editorReferenceNode,
      linkAhead: (name: string) => linkAhead(name),
    };
  }, [effectiveEditable, identity.schemaType, linkAhead, sharedReferenceCatalog]);
  const referenceDrop = useMemo(
    () =>
      referenceDropOptions({
        catalog: () =>
          sharedReferenceCatalog && {
            ...sharedReferenceCatalog,
            referenceNode: editorReferenceNode,
          },
        labels: {
          accept: t`Mention`,
          unavailable: t`Can’t mention that here`,
          code: t`Can’t mention inside code`,
        },
      }),
    [sharedReferenceCatalog],
  );
  const pasteTargets = useMemo(
    () =>
      linkableDocuments.documents.flatMap((document) => {
        const parsed = parseToolAddress(document.uri);
        return parsed && isLinkDocumentAddress(parsed)
          ? [{ documentId: document.documentId, uri: document.uri }]
          : [];
      }),
    [linkableDocuments],
  );
  const wikilinkPasteCatalog = useCallback(
    () =>
      identity.schemaType === "document" && linkableDocuments.complete
        ? { holderUri, targets: pasteTargets, linkAhead }
        : null,
    [holderUri, identity.schemaType, linkAhead, linkableDocuments.complete, pasteTargets],
  );

  const leaveHintId = useId();
  const editorProps = useMemo<NonNullable<EditorOptions["editorProps"]>>(
    () => ({
      scrollMargin: { top: 8, bottom: 56, left: 0, right: 0 },
      scrollThreshold: { top: 8, bottom: 56, left: 0, right: 0 },
      attributes: {
        class: cn(
          editorProseClass(showToolbar ? "docked" : "none"),
          bodyStyle === "reading" && "definition-body-prose",
          bodyStyle === "raw" && "definition-raw-prose",
        ),
        "aria-label": ariaLabel ?? t`Collaborative document editor`,
        "aria-describedby": leaveHintId,
      },
    }),
    [ariaLabel, bodyStyle, showToolbar, leaveHintId],
  );

  const editor = useMountedEditor({
    identity,
    session,
    user: { accountId },
    placeholder: t`Start writing…`,
    slashCommandCatalog,
    atReferenceCatalog,
    referenceDrop,
    wikilinkPasteCatalog,
    surface: {
      editable: effectiveEditable,
      editorProps,
      publishPresence: active,
      fold,
      livePreview,
    },
  });

  usePaintPending(editor === null || paintPending);
  useRefreshTurnCardsOnEdit(editor, documentId);

  const onEditorRef = useRef(onEditor);
  onEditorRef.current = onEditor;
  useEffect(() => {
    editorRef.current = editor;
    onEditorRef.current?.(editor);
    return () => {
      onEditorRef.current?.(null);
    };
  }, [editor]);

  const afterPaintRelease = useAfterPaintRelease();
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const onFocusOut = (event: FocusEvent) => {
      if (
        !(
          event.relatedTarget instanceof Element &&
          event.relatedTarget.hasAttribute("data-paint-status")
        )
      )
        return;
      afterPaintRelease(() => {
        if (!editor.isDestroyed && document.activeElement?.hasAttribute("data-paint-status"))
          editor.view.focus();
      });
    };
    dom.addEventListener("focusout", onFocusOut);
    return () => dom.removeEventListener("focusout", onFocusOut);
  }, [afterPaintRelease, editor]);

  useEffect(() => {
    if (!editor || !active) return;
    const focusPosition = effectiveEditable ? claimEditorFocus(focusKey) : null;
    if (!focusPosition && !inMain) return;
    let release: (() => void) | null = null;
    let mounted = true;
    afterPaintRelease(() => {
      if (!mounted || editor.isDestroyed) return;
      if (focusPosition && focusIsFree())
        editor.commands.focus(focusPosition, { scrollIntoView: false });
      if (inMain) release = joinMain(editor.view.dom, { text: true });
    });
    return () => {
      mounted = false;
      release?.();
    };
  }, [afterPaintRelease, active, inMain, editor, effectiveEditable, focusKey]);

  useEffect(() => {
    if (!editor || !active) return;
    return registerLiveRangeEditor(documentId, {
      editor,
      session,
      localContentReady: surfaceOptions.localContentReady === true,
    });
  }, [active, documentId, editor, session, surfaceOptions.localContentReady]);

  useEffect(
    () => () => {
      editorRef.current = null;
    },
    [],
  );

  useReadingPosition({
    editor,
    pane: scrollContainerRef,
    accountId,
    documentId,
    active,
    session,
    signal: accountEpoch,
  });

  const roomHydrated =
    editor !== null &&
    !editor.isDestroyed &&
    (surfaceOptions.localContentReady === true ||
      snapshot.status === "synced" ||
      snapshot.status === "detached" ||
      snapshot.status === "offline");

  const chapterReferences = useChapterReferences(
    editor,
    active && identity.schemaType === "document",
  );
  const noteReferences = useMemo<readonly NoteReference[]>(
    () =>
      chapterReferences.references.filter(
        (item): item is NoteReference => item.kind === "note" && item.documentId !== null,
      ),
    [chapterReferences.references],
  );
  const registerPage = useRegisterPageNotes();
  useEffect(() => {
    if (!registerPage || !active || !projectId || !editor || !showWordCount) return;
    return registerPage({
      pageId: documentId,
      holderUri,
      draftId,
      editor,
      references: noteReferences,
    });
  }, [
    registerPage,
    active,
    projectId,
    editor,
    showWordCount,
    documentId,
    holderUri,
    draftId,
    noteReferences,
  ]);
  const hasReferencesSurface =
    identity.schemaType === "document" && chapterReferences.counts.all > 0;

  const editorComments = useEditorComments({
    editor,
    scrollRef: scrollContainerRef,
    chapterCommentsRef,
    projectId: projectId ?? null,
    documentId,
    draftId,
    holderUri,
    active,
    roomHydrated,
    schemaType: identity.schemaType,
    hasReferences: hasReferencesSurface,
  });

  const showInternalLinksInProse = editorComments.viewMode === "writing";
  const showCommentsInProse = editorComments.commentsVisible;
  const showCommentsToggle = editorComments.hasCommentSurface && showCommentsInProse;
  const showReferencesToggle = hasReferencesSurface && showInternalLinksInProse;
  const showRightColumnBar = Boolean(projectId && (showCommentsToggle || showReferencesToggle));

  useEffect(() => {
    if (!showInternalLinksInProse && editor && !editor.isDestroyed) {
      getLinkSurface(editor)?.showHint(null);
    }
  }, [editor, showInternalLinksInProse]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    setInlineCommentDisplay(editor, editorComments.effectiveInlineComments);
  }, [editor, editorComments.effectiveInlineComments]);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    setInlineCommentRevealHandler(editor, editorComments.revealInlineComments);
    return () => {
      setInlineCommentRevealHandler(editor, null);
    };
  }, [editor, editorComments.revealInlineComments]);

  const selectAnchoredComment = useCallback(
    (commentId: string) => {
      if (!editor) return;
      getCommentDisplay(editor)?.setActiveCommentId(commentId);
      editor.view.dom
        .querySelector(`span[data-comment-id="${CSS.escape(commentId)}"]`)
        ?.scrollIntoView({
          block: "center",
          inline: "nearest",
          behavior: "smooth",
        });
    },
    [editor],
  );

  const queryClient = useQueryClient();
  const prefetchReferences = useCallback(() => {
    if (!projectId) return;
    let prefetched = 0;
    for (const item of chapterReferences.references) {
      if (item.resolution?.state !== "document" || !item.documentId) continue;
      prefetchDocumentPreviewRead(queryClient, projectId, item.documentId);
      prefetched += 1;
      if (prefetched >= 8) break;
    }
  }, [chapterReferences.references, projectId, queryClient]);

  const isNote = Boolean(holderUri && classifyDocumentKind(holderUri) === "note");
  const documentKind = isNote ? "note" : "chapter";

  // The Notepad popout renders outside any pane.
  const inPane = useOptionalPanePlace() !== null;
  const eligibleProseCheckDocument =
    identity.schemaType === "document" && !isNote && !documentInTrash && showWordCount;
  const cleanMode = editorComments.viewMode === "clean";

  const chapterComments =
    editorComments.hasChapterCommentsSection && showCommentsInProse && editor ? (
      <ChapterCommentsSection
        ref={chapterCommentsRef}
        scope={editorComments.scope}
        documentKind={documentKind}
        openChapterComments={editorComments.openChapterComments}
        resolvedComments={editorComments.resolvedComments}
        anchoredCommentIds={editorComments.anchoredCommentIds}
        canComment={editorComments.canComment}
        onDeleted={editorComments.setDeleted}
        onSelectAnchoredComment={selectAnchoredComment}
      />
    ) : null;
  const commentsOverlay =
    editorComments.hasCommentSurface && showCommentsInProse && projectId && editor && active ? (
      <EditorCommentsLayer
        editor={editor}
        scrollRef={scrollContainerRef}
        scope={editorComments.scope}
        onDeleted={editorComments.setDeleted}
        comments={editorComments.comments}
        marginOpen={editorComments.commentsMarginOpen}
        onUnfoldMargin={editorComments.unfoldMargin}
        canComment={editorComments.canComment}
        composer={editorComments.composer}
        onCloseComposer={editorComments.closeComposer}
      />
    ) : null;

  return (
    <EditorScopeProvider
      projectId={scope.projectId}
      documentId={documentId}
      mountAlias={mountAlias}
      draftId={draftId}
      workId={scope.workId}
      rootThreadId={scope.rootThreadId}
      holderUri={holderUri}
    >
      <EditorCommentActionsProvider value={editorComments.actions}>
        <section
          className="meridian-editor-shell relative flex h-full min-h-0 flex-col"
          data-hide-internal-links={!showInternalLinksInProse || undefined}
          data-hide-comments={!showCommentsInProse || undefined}
          data-inline-comments={editorComments.effectiveInlineComments}
        >
          <EditorCanvas
            editor={editor}
            hideBody={paintPending}
            definitionSurface={bodyStyle === "reading" || bodyStyle === "raw"}
            active={active}
            commentMargin={editorComments.rightColumnOpen}
            hasChapterComments={editorComments.hasChapterCommentsSection && showCommentsInProse}
            notices={
              <>
                <SchemaNotices fence={snapshot.schemaFence} />
                {editor && extraNotices ? extraNotices(editor, effectiveEditable) : null}
              </>
            }
            lead={editor && lead ? lead(editor, effectiveEditable) : null}
            toolbar={
              showToolbar ? (
                <DocumentToolbar
                  editor={editor}
                  editable={effectiveEditable}
                  schemaType={identity.schemaType}
                  onUploadFigure={() => openImagePicker(editor, imageCaretTarget(editor))}
                  uploadAvailable={Boolean(projectId)}
                  viewMode={
                    showCommentsBar && identity.schemaType === "document"
                      ? editorComments.viewMode
                      : undefined
                  }
                  onViewModeChange={
                    showCommentsBar && identity.schemaType === "document"
                      ? editorComments.setViewMode
                      : undefined
                  }
                  inlineCommentDisplay={
                    showCommentsBar && identity.schemaType === "document"
                      ? editorComments.effectiveInlineComments
                      : undefined
                  }
                  onInlineCommentDisplayChange={
                    showCommentsBar && identity.schemaType === "document"
                      ? (next) => {
                          editorComments.setInlineCommentDisplay(next);
                          if (editor && !editor.isDestroyed) setInlineCommentDisplay(editor, next);
                        }
                      : undefined
                  }
                />
              ) : undefined
            }
            commentsBar={
              showCommentsBar && showRightColumnBar ? (
                <EditorCommentsBar
                  showComments={showCommentsToggle}
                  showReferences={showReferencesToggle}
                  documentKind={documentKind}
                  openCommentCount={editorComments.openCount}
                  hasPassageComments={editorComments.hasOpenPassageComments}
                  referenceCount={chapterReferences.counts.all}
                  rightColumnMode={editorComments.rightColumnMode}
                  onToggleComments={editorComments.toggleMargin}
                  onToggleReferences={editorComments.toggleReferences}
                  onPrefetchReferences={prefetchReferences}
                  onJumpToChapterComments={() => chapterCommentsRef.current?.scrollToSection()}
                />
              ) : null
            }
            referencesPanel={
              editorComments.rightColumnMode === "references" && editor && active ? (
                <EditorReferencesPanel
                  editor={editor}
                  scrollRef={scrollContainerRef}
                  references={chapterReferences.references}
                  counts={chapterReferences.counts}
                />
              ) : null
            }
            comments={
              chapterComments || commentsOverlay ? (
                <CommentSurfaceProvider
                  holderUri={holderUri}
                  index={linkableDocuments}
                  referenceCatalog={sharedReferenceCatalog}
                  active={active && editorComments.hasCommentSurface}
                >
                  {chapterComments}
                  {commentsOverlay}
                </CommentSurfaceProvider>
              ) : null
            }
            bottomNotices={
              active ? (
                <>
                  <DocumentBottomNoticeSlotHost />
                  {editorComments.deleted ? (
                    <ActionNotice
                      sentence={t`Comment deleted`}
                      action={{
                        label: t`Undo`,
                        onClick: () => void editorComments.undoDelete(),
                        pending: editorComments.undoPending,
                      }}
                      onDismiss={() => editorComments.setDeleted(null)}
                      className={cn(dropdownPanelClass, "pointer-events-auto")}
                    />
                  ) : null}
                </>
              ) : null
            }
            bottomTrailing={
              <>
                <AiCheckStatus
                  editor={editor}
                  projectId={projectId ?? null}
                  documentId={documentId}
                  holderUri={holderUri}
                  cleanMode={cleanMode}
                />
                {projectId && documentInTrash ? (
                  <InTrashStatus documentId={documentId} />
                ) : (
                  <SyncStatus session={session} />
                )}
                {editor && showWordCount ? <WordCount editor={editor} /> : null}
              </>
            }
            scrollRef={scrollContainerRef}
          />
          <ProseCheckRuntime
            editor={editor}
            scrollRef={scrollContainerRef}
            documentId={documentId}
            draftId={draftId}
            active={active}
            canOwn={inPane}
            eligibleDocument={eligibleProseCheckDocument}
            cleanMode={cleanMode}
          />
          <FindingCardHost
            editor={editor}
            projectId={projectId ?? null}
            documentId={documentId}
            holderUri={holderUri}
          />
          <EditorChromeHost editor={editor} active={active} />
          <span id={leaveHintId} hidden>
            <Trans>Tab types a tab. To leave the document, press Escape, then Tab.</Trans>
          </span>
          <ProjectLinkRuntime
            editor={editor}
            documentId={documentId}
            baseUri={holderUri}
            index={linkableDocuments}
            active={active}
          />
          <ImageIngressRuntime editor={editor} projectId={projectId} holderUri={holderUri} />
          <FileDropRuntime editor={editor} documentId={documentId} holderUri={holderUri} />
        </section>
      </EditorCommentActionsProvider>
    </EditorScopeProvider>
  );
}

export function PendingEditorShell({
  showToolbar = true,
  active = true,
  held = false,
}: EditorSurfaceOptions) {
  usePaintPending();
  return (
    <section className="meridian-editor-shell relative flex h-full min-h-0 flex-col">
      <EditorCanvas
        editor={null}
        active={active && !held}
        toolbar={showToolbar ? <DocumentToolbar editor={null} /> : undefined}
      />
    </section>
  );
}

function EditorCanvas({
  editor,
  hideBody = false,
  definitionSurface = false,
  active,
  commentMargin = false,
  hasChapterComments = false,
  notices,
  lead,
  toolbar,
  commentsBar,
  bottomNotices,
  bottomTrailing,
  referencesPanel,
  comments,
  scrollRef,
  onScroll,
}: {
  editor: Editor | null;
  hideBody?: boolean;
  definitionSurface?: boolean;
  active: boolean;
  commentMargin?: boolean;
  hasChapterComments?: boolean;
  notices?: ReactNode;
  lead?: ReactNode;
  toolbar?: ReactNode;
  commentsBar?: ReactNode;
  bottomNotices?: ReactNode;
  bottomTrailing?: ReactNode;
  referencesPanel?: ReactNode;
  comments?: ReactNode;
  scrollRef?: RefObject<HTMLDivElement | null>;
  onScroll?: UIEventHandler<HTMLDivElement>;
}) {
  const touch = useCoarsePointer();
  const taken = useToolbarTaken() && active;
  const hasBottomDock = useBottomDockMounted() && active;
  useEffect(
    () =>
      editor && touch && scrollRef?.current
        ? holdPictureCapThroughKeyboard(editor.view, scrollRef.current)
        : undefined,
    [editor, touch, scrollRef],
  );

  return (
    <EditorSurfaceFrame
      notices={notices}
      toolbarLeading={active ? <DocumentLeadingSlotHost /> : null}
      toolbar={toolbar}
      toolbarHeld={taken ? <DocumentToolbarSlotHost /> : null}
      toolbarTrailing={
        active ? (
          <div className="flex min-w-0 items-center gap-1">
            <DocumentStateSlotHost />
            {commentsBar}
          </div>
        ) : null
      }
      subheader={active ? <DocumentSubheaderSlotHost /> : null}
      bottomNotices={bottomNotices}
      bottomDock={active ? <DocumentBottomDockSlotHost /> : null}
      bottomTrailing={bottomTrailing}
      hasBottomDock={hasBottomDock}
      commentMargin={commentMargin}
      scrollRef={scrollRef}
      scrollClassName="meridian-editor-pane meridian-editor main-pane"
      onScroll={onScroll}
    >
      {referencesPanel}
      {editor && lead ? (
        <div
          className={cn(
            editorProseHorizontalInset,
            "shrink-0 pt-5",
            definitionSurface && "definition-lead",
          )}
        >
          {lead}
        </div>
      ) : null}
      {editor ? (
        <EditorContent
          editor={editor}
          className={cn(
            lead && !hasChapterComments ? "flex min-h-48 flex-1 flex-col" : editorColumnFill,
            hideBody && "invisible",
          )}
        />
      ) : (
        <DelayedContentSkeleton />
      )}
      {comments}
    </EditorSurfaceFrame>
  );
}
