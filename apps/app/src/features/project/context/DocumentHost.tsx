import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SpaceMountSummary } from "@meridian/contracts/protocol";
import { entryTitle } from "@meridian/contracts/protocol";
import type { Work } from "@meridian/contracts/works";
import { AlertCircle, Loader2 } from "lucide-react";
import { type ReactNode, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useOptionalPresentedDocuments } from "@/client/account/account-context";
import { placeTab } from "@/client/project-shell/open-document-from-file";
import type { MountedPlace } from "@/client/project-shell/presented-documents";
import { contextRouteRequest } from "@/client/project-shell/project-route";
import { ownerOfSource, useProjectTrees } from "@/client/query/useProjectTrees";
import { useSpaceMounts } from "@/client/query/useSpaceMounts";
import { useMountEditable } from "@/client/query/useSpaceSharing";
import { useWorkState } from "@/client/query/work-state";
import type { OpenDocument } from "@/client/stores";
import { DelayedContentSkeleton } from "@/components/app/DelayedContentSkeleton";
import { SurfaceLoadFailure } from "@/components/app/LoadFailure";
import { PaintCapture, PaintHold, PaintScope } from "@/components/app/PaintHold";
import { retryableLazy, SurfaceErrorBoundary } from "@/components/app/SurfaceErrorBoundary";
import { useOptionalDraftReview } from "@/features/draft-review/DraftReviewProvider";
import { ReviewChangesButton } from "@/features/draft-review/ReviewChangesButton";
import { ReviewEscapeScope } from "@/features/draft-review/ReviewEscapeScope";
import { useDraftPage, useReviewMode } from "@/features/draft-review/review-mode";
import { DocumentVersionMenu } from "@/features/editor/DocumentVersionMenu";
import {
  DocumentStatePortal,
  DocumentStateSlotProvider,
  DocumentToolbarLeadingPortal,
} from "@/features/editor/document-state-slot";
import { MainSurface } from "@/features/editor/MainSurface";
import { PassageNotice } from "@/features/editor/PassageNotice";
import { cn } from "@/lib/utils";
import { DocumentReviewProvider } from "../DocumentReview";
import { MobileDocumentReview } from "../mobile/MobileDocumentReview";
import { PanePlaceContext } from "../pane-place";
import type { ChatNavigation } from "../routing/chat-navigation";
import { useOpenContextRoute } from "../routing/ProjectNavigationContext";
import { SideHistoryButtons, TabHistoryButtons } from "../shell/TabHistoryButtons";
import { pageSheetClass } from "../shell/tab-chip";
import type { MainDocument } from "../views";
import { EndedWorkNotice } from "../work/EndedWorkNotice";
import { ContextDocumentHost, type EditableOpenDocument } from "./ContextDocumentHost";
import { ContextViewerHost } from "./ContextViewerHost";
import { DocumentIdentityBar } from "./DocumentIdentityBar";
import { DocumentPaneChrome } from "./DocumentPaneChrome";
import {
  DESKTOP_DOCUMENT_PRESENTATION,
  PHONE_DOCUMENT_PRESENTATION,
  POPOUT_DOCUMENT_PRESENTATION,
} from "./document-presentation";
import { recentOpening } from "./recent-opening";
import { useDocumentStanding } from "./use-document-standing";
import { useDocumentLiveness } from "./use-draft-only-presentation";
import {
  type IdentityCommitOwnership,
  type IdentityCommitted,
  identityCommitMayNavigate,
  identityCommitRoute,
} from "./use-identity-commit";
import { useRecordOpenedDocument } from "./use-record-opened-document";

export type DocumentPlace = MountedPlace | "popout";

export type DocumentHostProps = {
  projectId: string;
  document: OpenDocument;
  place: DocumentPlace;
  visible: boolean;
  main?: MainDocument;
  presentation: "desktop" | "phone";
  header?: ReactNode;
  toolbarTrailing?: ReactNode;
  editorWorkId: string | null;
};

export function DocumentHost(props: DocumentHostProps) {
  const { projectId, place } = props;
  const tab = useCurrentDescriptor(projectId, props.document, place === "main");
  const onScreen = place !== "kept" && props.visible;
  useMountDocument(projectId, tab, place);
  return (
    <PanePlaceContext.Provider
      value={place === "popout" ? null : place === "side" ? "side" : "main"}
    >
      <DocumentReviewProvider projectId={projectId} document={tab} showing={onScreen}>
        <ReviewEscapeScope>
          {place === "main" && props.main ? (
            <MainDocumentBinding
              projectId={projectId}
              document={tab}
              draftOnly={props.main.draftOnly}
            />
          ) : null}
          {props.presentation === "phone" ? (
            place === "main" ? (
              <PhoneDocumentFrame projectId={projectId} document={tab} />
            ) : (
              <div className="flex h-full min-h-0 flex-col">
                {props.header}
                <div className="min-h-0 flex-1">
                  <PhoneDocumentFrame projectId={projectId} document={tab} />
                </div>
              </div>
            )
          ) : (
            <DesktopDocumentFrame {...props} document={tab} onScreen={onScreen} />
          )}
        </ReviewEscapeScope>
      </DocumentReviewProvider>
    </PanePlaceContext.Provider>
  );
}

function useCurrentDescriptor(projectId: string, tab: OpenDocument, main: boolean): OpenDocument {
  const trees = useProjectTrees(projectId, { includeMounts: true });
  if (main) return tab;
  const found = trees.find(tab.documentId);
  const placed = placeTab(
    found && { scheme: found.source.scheme, file: found.file, owner: ownerOfSource(found.source) },
    trees.isComplete,
  );
  return placed.kind === "projected" ? placed.document : tab;
}

function useMountDocument(projectId: string, tab: OpenDocument, place: DocumentPlace) {
  const presented = useOptionalPresentedDocuments();
  const [token] = useState(() => crypto.randomUUID());
  useLayoutEffect(() => {
    if (place === "popout") return;
    presented?.mount(token, projectId, tab, place);
  }, [presented, token, projectId, tab, place]);
  useLayoutEffect(() => () => presented?.unmount(token), [presented, token]);
}

function MainDocumentBinding({
  projectId,
  document,
  draftOnly,
}: {
  projectId: string;
  document: OpenDocument;
  draftOnly: boolean;
}) {
  const liveness = useDocumentLiveness(projectId, document);

  const record = useRecordOpenedDocument();
  const recorded = useRef<string | null>(null);
  useEffect(() => {
    if (draftOnly || liveness !== "live") {
      recorded.current = null;
      return;
    }
    if (recorded.current === document.documentId) return;
    const opening = recentOpening(projectId, document, new Date().toISOString());
    if (!opening) return;
    recorded.current = document.documentId;
    record(opening);
  }, [draftOnly, liveness, document, projectId, record]);
  return null;
}

function DesktopDocumentFrame({
  projectId,
  document,
  place,
  header,
  toolbarTrailing,
  onScreen,
  editorWorkId,
}: DocumentHostProps & { onScreen: boolean }) {
  const { mounted, blocked } = useMountedDocumentSpace(projectId, document);
  const freeze = useEndedWork(projectId, document);
  const spaceReadOnly = useDocumentReadOnly(projectId, document, mounted);
  return (
    <div
      className="flex h-full min-h-0 w-full min-w-0 flex-1 flex-col"
      role={place === "main" ? "main" : undefined}
    >
      {header}
      <PaintScope active={onScreen}>
        <PaintHold
          status={t`Opening ${entryTitle(document)}`}
          className={cn(
            place !== "popout" && pageSheetClass(place === "side"),
            "relative flex min-h-0 flex-1 flex-col",
          )}
        >
          <PaintCapture surface={document.documentId} />
          {blocked ? (
            <DocumentOpenStatus
              opening={blocked === "loading"}
              failed={blocked === "unavailable"}
            />
          ) : (
            <DocumentStateSlotProvider>
              <DesktopDocumentChrome
                projectId={projectId}
                document={document}
                mounted={mounted}
                freeze={freeze}
                spaceReadOnly={spaceReadOnly}
                place={place}
                onScreen={onScreen}
                editorWorkId={editorWorkId}
                toolbarTrailing={toolbarTrailing}
              />
              {document.kind === "viewer" ? (
                <div className="flex min-h-0 flex-1 flex-col">
                  <ContextViewerHost
                    projectId={mounted?.targetSpaceId ?? projectId}
                    document={document}
                    inMain={place === "main"}
                  />
                </div>
              ) : (
                <div className="relative min-h-0 flex-1">
                  <EditableDocument
                    projectId={projectId}
                    document={document}
                    mounted={mounted}
                    readOnly={freeze !== null || spaceReadOnly}
                    active={onScreen}
                    place={place}
                  />
                </div>
              )}
            </DocumentStateSlotProvider>
          )}
        </PaintHold>
      </PaintScope>
    </div>
  );
}

function EditableDocument({
  projectId,
  document,
  mounted,
  readOnly,
  active,
  place,
}: {
  projectId: string;
  document: EditableOpenDocument;
  mounted: SpaceMountSummary | null;
  readOnly: boolean;
  active: boolean;
  place: DocumentPlace;
}) {
  return (
    <ContextDocumentHost
      projectId={projectId}
      sessionProjectId={mounted?.targetSpaceId ?? projectId}
      document={document}
      active={active}
      readOnly={readOnly}
      inMain={place === "main"}
      presentation={
        place === "popout" ? POPOUT_DOCUMENT_PRESENTATION : DESKTOP_DOCUMENT_PRESENTATION
      }
    />
  );
}

function DesktopDocumentChrome({
  projectId,
  document,
  mounted,
  freeze,
  spaceReadOnly,
  place,
  onScreen,
  editorWorkId,
  toolbarTrailing,
}: {
  projectId: string;
  document: OpenDocument;
  mounted: SpaceMountSummary | null;
  freeze: Work | null;
  spaceReadOnly: boolean;
  place: DocumentPlace;
  onScreen: boolean;
  editorWorkId: string | null;
  toolbarTrailing?: ReactNode;
}) {
  const openRoute = useOpenContextRoute();
  const fileInWork =
    document.kind !== "new" && document.scheme === "scratch" && document.rootThreadId === undefined;
  const onCommitted = (
    documentId: string,
    next: IdentityCommitted,
    ownership: IdentityCommitOwnership,
  ) => {
    if (place !== "main" || !openRoute) return;
    if (!identityCommitMayNavigate(ownership, document.documentId, documentId)) return;
    const { request, options } = identityCommitRoute(documentId, next);
    void openRoute(request, options).then(
      (settlement) => {
        if (settlement.kind === "failed") reportError(settlement.error);
      },
      (error: unknown) => reportError(error),
    );
  };
  return (
    <>
      {place === "main" && openRoute ? (
        <DocumentToolbarLeadingPortal>
          <TabHistoryButtons projectId={projectId} open={openRoute} active={onScreen} />
        </DocumentToolbarLeadingPortal>
      ) : place === "side" ? (
        <DocumentToolbarLeadingPortal>
          <SideHistoryButtons projectId={projectId} active={onScreen} />
        </DocumentToolbarLeadingPortal>
      ) : null}
      {toolbarTrailing ? <DocumentStatePortal>{toolbarTrailing}</DocumentStatePortal> : null}
      <DocumentIdentityBar
        key={document.documentId}
        projectId={projectId}
        editorWorkId={editorWorkId}
        document={document}
        mounted={mounted}
        readOnly={Boolean((fileInWork && freeze) || spaceReadOnly)}
        onCommitted={onCommitted}
        onOpenExisting={(scheme, path, owner) => {
          void openRoute?.(
            contextRouteRequest({
              scheme,
              path,
              workId: owner.workId,
              rootThreadId: owner.rootThreadId,
            }),
          );
        }}
      />
      <DocumentPaneChrome
        projectId={mounted?.targetSpaceId ?? projectId}
        document={document}
        freeze={freeze}
      />
    </>
  );
}

function PhoneDocumentFrame({
  projectId,
  document,
}: {
  projectId: string;
  document: OpenDocument;
}) {
  const { mounted, blocked } = useMountedDocumentSpace(projectId, document);
  const name = entryTitle(document);
  return (
    <PaintHold
      status={name ? t`Opening ${name}` : t`Opening document`}
      className="paper relative h-full min-h-0"
    >
      <PaintCapture surface={document.documentId} />
      {blocked ? (
        <DocumentOpenStatus opening={blocked === "loading"} failed={blocked === "unavailable"} />
      ) : document.kind === "viewer" ? (
        <ContextViewerHost projectId={mounted?.targetSpaceId ?? projectId} document={document} />
      ) : (
        <MobileDocumentReview projectId={projectId} document={document}>
          <PhoneEditor projectId={projectId} document={document} mounted={mounted}>
            <PassageNotice documentId={document.documentId} />
          </PhoneEditor>
        </MobileDocumentReview>
      )}
    </PaintHold>
  );
}

function PhoneEditor({
  projectId,
  document,
  mounted,
  children,
}: {
  projectId: string;
  document: EditableOpenDocument;
  mounted: SpaceMountSummary | null;
  children?: ReactNode;
}) {
  const freeze = useEndedWork(projectId, document);
  const spaceReadOnly = useDocumentReadOnly(projectId, document, mounted);
  const review = useReviewMode();
  return (
    <DocumentStateSlotProvider>
      {review?.documentId === document.documentId ? null : (
        <DocumentStatePortal>
          <DocumentVersionMenu projectId={projectId} document={document} touch />
          <ReviewChangesButton document={document} />
        </DocumentStatePortal>
      )}
      {freeze ? (
        <EndedWorkNotice projectId={projectId} work={freeze} className="shrink-0 px-2 pt-2" />
      ) : null}
      <div className="relative min-h-0 flex-1">
        {children}
        <ContextDocumentHost
          projectId={projectId}
          sessionProjectId={mounted?.targetSpaceId ?? projectId}
          document={document}
          active
          readOnly={freeze !== null || spaceReadOnly}
          presentation={PHONE_DOCUMENT_PRESENTATION}
        />
      </div>
    </DocumentStateSlotProvider>
  );
}

export function MainDocumentStatus({ main }: { main: MainDocument }) {
  const { catalogResolved, addressState, isError } = main;
  const opening = addressState === "pending";
  const failed = !opening && (isError || catalogResolved);
  return <DocumentOpenStatus opening={opening} failed={failed} />;
}

function DocumentOpenStatus({ opening, failed }: { opening: boolean; failed: boolean }) {
  return (
    <div
      className={cn(
        "grid h-full place-items-center px-6 text-center text-sm",
        failed ? "text-destructive" : "text-muted-foreground",
      )}
    >
      <PaintCapture
        state={opening ? "pending" : failed ? "failed" : "painted"}
        surface={opening ? "opening" : failed ? "error" : "viewer"}
      />
      {opening ? (
        <div className="flex items-center gap-2">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          <Trans>Opening document…</Trans>
        </div>
      ) : failed ? (
        <MainSurface joined className="flex items-center gap-2">
          <AlertCircle className="size-4" aria-hidden />
          <Trans>Couldn't open this document.</Trans>
        </MainSurface>
      ) : null}
    </div>
  );
}

const trashedDocumentLazy = retryableLazy(() =>
  import("./TrashedDocument").then((m) => ({ default: m.TrashedDocument })),
);
const LazyTrashedDocument = trashedDocumentLazy.Component;

export function TrashedDocumentHost({
  projectId,
  documentId,
  place = "main",
  openChat,
  toolbarLeading,
}: {
  projectId: string;
  documentId: string;
  place?: "main" | "side";
  openChat: ChatNavigation["openChat"] | null;
  toolbarLeading?: ReactNode;
}) {
  const deleted = useDocumentStanding(projectId, documentId).kind === "deleted";
  return (
    <div className="flex h-full min-h-0 flex-col">
      {toolbarLeading ? (
        <div className="flex min-h-8 shrink-0 items-center gap-1 px-3 coarse:min-h-11">
          {toolbarLeading}
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        {deleted ? (
          <MainSurface joined className="p-4 text-sm text-muted-foreground">
            <Trans>No longer available</Trans>
          </MainSurface>
        ) : (
          <SurfaceErrorBoundary
            onReset={trashedDocumentLazy.reset}
            fallback={(retry) => (
              <MainSurface joined className="h-full">
                <SurfaceLoadFailure
                  title={<Trans>Couldn’t open this document</Trans>}
                  onRetry={retry}
                />
              </MainSurface>
            )}
          >
            <Suspense fallback={<DelayedContentSkeleton className="h-full" />}>
              <LazyTrashedDocument
                projectId={projectId}
                documentId={documentId}
                place={place}
                openChat={openChat}
              />
            </Suspense>
          </SurfaceErrorBoundary>
        )}
      </div>
    </div>
  );
}

function useEndedWork(projectId: string, document: OpenDocument): Work | null {
  const reviewWork = useOptionalDraftReview()?.controller.work ?? null;
  const page = useDraftPage();
  const workId =
    document.kind !== "new" && document.scheme === "scratch"
      ? document.workId
      : page?.documentId === document.documentId && reviewWork
        ? reviewWork.id
        : null;
  const state = useWorkState(projectId, workId);
  return state.kind === "ended" ? state.work : null;
}

function useDocumentReadOnly(
  projectId: string,
  document: OpenDocument,
  mounted: SpaceMountSummary | null,
): boolean {
  const { editable: mountEditable, canEditSpace } = useMountEditable(projectId, mounted);
  if (document.kind !== "new" && document.scheme === "home") return false;
  if (mounted) return !mountEditable;
  return !canEditSpace;
}

function useMountedDocumentSpace(projectId: string, document: OpenDocument) {
  const mountAlias = document.kind !== "new" ? document.mountAlias : undefined;
  const isMountedDoc = Boolean(mountAlias);
  const { resolveMount, isLoading } = useSpaceMounts(projectId, { enabled: isMountedDoc });
  const mounted = isMountedDoc ? resolveMount(mountAlias) : null;
  const blocked = isMountedDoc && !mounted ? (isLoading ? "loading" : "leaving") : null;
  return { mounted, blocked };
}
