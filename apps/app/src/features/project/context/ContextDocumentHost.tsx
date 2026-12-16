import { Trans } from "@lingui/react/macro";
import { packageFileSegment } from "@meridian/contracts/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, Suspense, useEffect, useRef, useState } from "react";
import { scratchListOf } from "@/client/query/useProjectTree";
import { refreshWorksSnapshot } from "@/client/query/works-projection-acquisition";
import type { OpenDocument } from "@/client/stores";
import { DelayedContentSkeleton } from "@/components/app/DelayedContentSkeleton";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { SurfaceLoadFailure } from "@/components/app/LoadFailure";
import { PaintCapture } from "@/components/app/PaintHold";
import { retryableLazy, SurfaceErrorBoundary } from "@/components/app/SurfaceErrorBoundary";
import type { DocumentSession, DocumentSessionSnapshot } from "@/core/editor/document-session";
import type { RoomAccess } from "@/core/transport/loro-room-transport";
import { AgentFileState } from "@/features/agents/AgentFileState";
import { definitionTargetOf } from "@/features/agents/definition/definition-target";
import {
  DocumentStatePortal,
  DocumentSubheaderPortal,
  useHasDocumentStateSlot,
} from "@/features/editor/document-state-slot";
import type { EditorViewProps } from "@/features/editor/EditorView";
import { MainSurface } from "@/features/editor/MainSurface";
import { loadMars } from "@/lib/mars-schema";

const editorViewLazy = retryableLazy(() =>
  import("@/features/editor/EditorView").then((m) => ({ default: m.EditorView })),
);
const definitionEditorViewLazy = retryableLazy(() => {
  void loadMars();
  return import("@/features/agents/definition/DefinitionDocumentHost").then((m) => ({
    default: m.DefinitionEditorView,
  }));
});
const LazyEditorView = editorViewLazy.Component;
const LazyDefinitionEditorView = definitionEditorViewLazy.Component;

import { useHostDocumentPaint } from "../DocumentReview";
import { DESKTOP_DOCUMENT_PRESENTATION, type DocumentPresentation } from "./document-presentation";
import { OpenDocumentSessionBoundary } from "./open-document-session";
import type { LiveDocumentBindingState } from "./use-live-document-binding";

export type EditableOpenDocument = Extract<OpenDocument, { kind: "tracked" | "new" }>;

export type ContextDocumentHostProps = {
  projectId: string;
  sessionProjectId: string;
  document: EditableOpenDocument;
  active: boolean;
  readOnly?: boolean;
  presentation?: DocumentPresentation;
  inMain?: boolean;
};

export function ContextDocumentHost({
  projectId,
  sessionProjectId,
  document,
  active,
  readOnly = false,
  presentation = DESKTOP_DOCUMENT_PRESENTATION,
  inMain = false,
}: ContextDocumentHostProps) {
  const bindingKeys = useRef(new WeakMap<object, string>());
  const paint = useHostDocumentPaint();
  const hasToolbarSlot = useHasDocumentStateSlot();
  const touch = presentation.bindingOwner === "mobile-project-document-host";
  const AgentStatePortal = touch ? DocumentSubheaderPortal : DocumentStatePortal;
  const shownDraftId = paint?.draft?.draftId ?? null;
  const editable = presentation.editable && !readOnly;
  const renderEditor = (
    session: DocumentSession | null,
    failed = false,
    localContentReady = false,
    retry?: () => void,
    failureReason: Extract<LiveDocumentBindingState, { kind: "failed" }>["reason"] | null = null,
  ): ReactNode => {
    const hosted = session !== null;
    const surface = failed ? "failed" : hosted ? "painted" : "pending";
    let bindingKey: string | undefined;
    if (session) {
      bindingKey = bindingKeys.current.get(session);
      if (!bindingKey) {
        bindingKey = `resource-editor:${crypto.randomUUID()}`;
        bindingKeys.current.set(session, bindingKey);
      }
    }
    const definition =
      document.kind === "tracked" && document.filetype === "markdown"
        ? definitionTargetOf(document.scheme, packageFileSegment(document.path, document.filetype))
        : null;
    const editorViewProps: EditorViewProps = {
      projectId: sessionProjectId,
      mountAlias: document.kind === "tracked" ? document.mountAlias : undefined,
      draftId: shownDraftId,
      documentId: document.documentId,
      focusKey: document.documentId,
      inMain,
      session: session ?? undefined,
      bindingKey,
      // A warm editor is hidden, not gone. Its chrome portals to
      // the body, where `hidden` on an ancestor means nothing.
      active,
      editable,
      showToolbar: editable && presentation.toolbar,
      showCommentsBar: presentation.commentsBar ?? presentation.toolbar,
      showWordCount: presentation.wordCount,
      detached: document.kind === "new",
      localContentReady,
      schemaType: document.kind === "tracked" ? document.schemaType : "document",
      filetype: document.kind === "tracked" ? document.filetype : undefined,
      showCollaborationDecorations: presentation.collaborationDecorations,
    };
    return (
      <>
        <PaintCapture surface={surface} state={surface} />
        <div
          data-context-editor-document-id={document.documentId}
          className="absolute inset-0 flex min-h-0 flex-col"
          aria-busy={!failed && !hosted}
        >
          {failed ? (
            retry && failureReason !== "not-visible" && failureReason !== "deleted" ? (
              <MainSurface joined={inMain && active} className="h-full">
                <SurfaceLoadFailure
                  title={<Trans>Couldn’t open this document</Trans>}
                  onRetry={retry}
                />
              </MainSurface>
            ) : (
              <div className="grid h-full place-items-center">
                <MainSurface joined={inMain && active} className="space-y-3 text-center">
                  <InlineErrorRow
                    message={
                      failureReason === "not-visible" ? (
                        <Trans>Access lost (not saving to the server)</Trans>
                      ) : (
                        <Trans>Couldn’t open this document.</Trans>
                      )
                    }
                    className="justify-center p-0"
                  />
                </MainSurface>
              </div>
            )
          ) : null}
          {!failed && !hosted ? <DelayedContentSkeleton className="absolute inset-0" /> : null}
          {failed || !hosted ? null : (
            <>
              {active ? (
                <RoomScopeCatalogCheck
                  projectId={projectId}
                  session={session}
                  readOnly={readOnly}
                />
              ) : null}
              {active && hasToolbarSlot && session.room.kind === "live" && !shownDraftId ? (
                <AgentStatePortal>
                  <AgentFileState
                    projectId={projectId}
                    document={document}
                    session={session}
                    writable={editable}
                    touch={touch}
                  />
                </AgentStatePortal>
              ) : null}
              <SurfaceErrorBoundary
                onReset={() => {
                  editorViewLazy.reset();
                  definitionEditorViewLazy.reset();
                }}
                fallback={(retryChunk) => (
                  <MainSurface joined={inMain && active} className="h-full">
                    <SurfaceLoadFailure
                      title={<Trans>Couldn’t open this document</Trans>}
                      onRetry={retryChunk}
                    />
                  </MainSurface>
                )}
              >
                <Suspense fallback={<DelayedContentSkeleton className="absolute inset-0" />}>
                  {definition ? (
                    <LazyDefinitionEditorView
                      key={document.documentId}
                      projectId={projectId}
                      target={definition}
                      editorProps={editorViewProps}
                    />
                  ) : (
                    <LazyEditorView {...editorViewProps} />
                  )}
                </Suspense>
              </SurfaceErrorBoundary>
            </>
          )}
        </div>
      </>
    );
  };
  const scratchList =
    document.kind === "tracked" && document.scheme === "scratch"
      ? (scratchListOf(document) ?? undefined)
      : undefined;
  return (
    <OpenDocumentSessionBoundary
      projectId={sessionProjectId}
      documentId={document.documentId}
      draftId={shownDraftId ?? undefined}
      list={scratchList}
      bindingOwner={presentation.bindingOwner}
    >
      {renderEditor}
    </OpenDocumentSessionBoundary>
  );
}

function RoomScopeCatalogCheck({
  projectId,
  session,
  readOnly,
}: {
  projectId: string;
  session: DocumentSession | null;
  readOnly: boolean;
}) {
  const queryClient = useQueryClient();
  const [access, setAccess] = useState<RoomAccess | null>(null);
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  useEffect(
    () => session?.subscribe((snapshot: DocumentSessionSnapshot) => setAccess(snapshot.access)),
    [session],
  );
  useEffect(() => {
    if (access === null || (access === "read") === readOnlyRef.current) return;
    void refreshWorksSnapshot(queryClient, projectId).catch(() => undefined);
  }, [access, projectId, queryClient]);
  return null;
}
