import { Trans } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useTreeVersionChoice } from "@/client/project-shell/store";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { refreshWorksSnapshot } from "@/client/query/works-projection-acquisition";
import type { OpenDocument } from "@/client/stores";
import { DelayedContentSkeleton } from "@/components/app/DelayedContentSkeleton";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { PaintCapture } from "@/components/app/PaintHold";
import { Button } from "@/components/ui/button";
import type { DocumentSession, DocumentSessionSnapshot } from "@/core/editor/document-session";
import type { RoomAccess } from "@/core/transport/loro-room-transport";
import {
  DefinitionEditorView,
  definitionTargetOf,
} from "@/features/agents/definition/DefinitionDocumentHost";
import { useDraftReview } from "@/features/draft-review/DraftReviewProvider";
import { EditorView, type EditorViewProps } from "@/features/editor/EditorView";
import { MainSurface } from "@/features/editor/MainSurface";
import { useHostDocumentPaint } from "../DocumentReview";
import { useOwnerDraftRows } from "../views";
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
  const accountId = useAccountId();
  const choice = useTreeVersionChoice(accountId, projectId);
  const { fileForDocument } = useDraftReview();
  const bindingKeys = useRef(new WeakMap<object, string>());
  const paint = useHostDocumentPaint();
  const shownDraftId = paint?.draft?.draftId ?? null;
  const draftRows = useOwnerDraftRows(projectId, shownDraftId);
  const draftRow = draftRows.rows.find((row) => row.documentId === document.documentId);
  const roomKnown = shownDraftId === null || draftRows.status !== "loading";
  // Apply and Discard drop the row while the page still pins the draft: the draft a chapter was
  // created in is remembered, so it keeps its live room instead of a fork that never was. Hiding
  // the pane clears the shown draft, which must not forget it, while an explicit Live choice does.
  const createdIn = useRef<string | null>(null);
  const created =
    draftRow?.isNew === true || fileForDocument(document.documentId)?.item.isNew === true;
  if (created && shownDraftId !== null) createdIn.current = shownDraftId;
  else if (
    (draftRow && !draftRow.isNew) ||
    choice === "live" ||
    (active && shownDraftId !== createdIn.current)
  )
    createdIn.current = null;
  const createdHere = created || (shownDraftId !== null && createdIn.current === shownDraftId);
  const forkDraftId = shownDraftId !== null && !createdHere ? shownDraftId : undefined;
  const queryClient = useQueryClient();
  const pinnedOwner = draftRows.status === "failed" ? shownDraftId : null;
  const retryDraftList = pinnedOwner
    ? () =>
        void queryClient.refetchQueries({
          queryKey: projectQueryKeys.drafts(projectId, pinnedOwner),
        })
    : null;
  const editable = presentation.editable && !readOnly;
  const renderEditor = (
    session: DocumentSession | null,
    sessionFailed = false,
    localContentReady = false,
    retrySession?: () => void,
    sessionFailure: Extract<LiveDocumentBindingState, { kind: "failed" }>["reason"] | null = null,
  ): ReactNode => {
    const failed = sessionFailed || retryDraftList !== null;
    const retry = retryDraftList ?? retrySession;
    const failureReason = retryDraftList ? null : sessionFailure;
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
      document.kind === "tracked" && document.schemaType === "code"
        ? definitionTargetOf(document.scheme, document.path)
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
      showToolbar: editable,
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
            <div className="grid h-full place-items-center">
              <MainSurface joined={inMain && active} className="space-y-3 text-center">
                <InlineErrorRow
                  message={
                    failureReason === "not-visible" ? (
                      <Trans>Access lost (not saving to the server)</Trans>
                    ) : (
                      <Trans>Couldn't open this document.</Trans>
                    )
                  }
                  className="justify-center p-0"
                />
                {retry && failureReason !== "not-visible" && failureReason !== "deleted" ? (
                  <Button type="button" size="sm" variant="secondary" onClick={retry}>
                    <Trans>Retry</Trans>
                  </Button>
                ) : null}
              </MainSurface>
            </div>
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
              {definition ? (
                <DefinitionEditorView
                  key={document.documentId}
                  projectId={projectId}
                  target={definition}
                  editorProps={editorViewProps}
                />
              ) : (
                <EditorView {...editorViewProps} />
              )}
            </>
          )}
        </div>
      </>
    );
  };
  return (
    <OpenDocumentSessionBoundary
      projectId={sessionProjectId}
      documentId={document.documentId}
      workOnly={createdHere}
      draftId={forkDraftId}
      held={!roomKnown}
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
