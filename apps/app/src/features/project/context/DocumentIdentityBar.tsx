import "./document-identity-row.css";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type {
  ContextOwner,
  ProjectContextTreeScheme,
  SpaceMountSummary,
} from "@meridian/contracts/protocol";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowRight, ArrowUpRight, Columns2, FileDown, Link2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { documentOriginalUrl } from "@/client/api/document-originals-api";
import { useProjectOriginals } from "@/client/query/useProjectOriginals";
import { useTreeList } from "@/client/query/useProjectTree";
import { useMountEditable, useSpaceRole } from "@/client/query/useSpaceSharing";
import type { OpenDocument } from "@/client/stores";
import { Chip } from "@/components/ui/chip";
import { IconButton } from "@/components/ui/icon-button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useTreeVersion } from "@/core/project-tree/tree-version";
import { AgentFileState } from "@/features/agents/AgentFileState";
import { PageNotice } from "@/features/draft-review/PageNotice";
import { ReviewBar } from "@/features/draft-review/ReviewBar";
import { ReviewChangesButton } from "@/features/draft-review/ReviewChangesButton";
import { ReviewSideHeader } from "@/features/draft-review/ReviewSideHeader";
import { ReviewTargetPicker } from "@/features/draft-review/ReviewTargetPicker";
import {
  setReviewLayout,
  setReviewSideSwapped,
  useChosenReviewLayout,
  useReviewFitsSide,
  useReviewLayout,
  useReviewMode,
  useReviewSideSwapped,
} from "@/features/draft-review/review-mode";
import { DocumentVersionMenu } from "@/features/editor/DocumentVersionMenu";
import {
  DocumentBottomDockPortal,
  DocumentStatePortal,
  DocumentSubheaderPortal,
} from "@/features/editor/document-state-slot";
import { ManuscriptStateSlot, useManuscriptState } from "@/features/editor/ManuscriptStateNotice";
import { escapeCssIdent } from "@/lib/css-selector";
import { projectAddressHref } from "../routing/project-address";
import { ChooseHomeChip, DeviceOnlyChip } from "./IdentityChips";
import { IdentityPlacementField } from "./IdentityPlacementField";
import { tabLocation } from "./identity-location";
import {
  type IdentityCommitOwnership,
  type IdentityCommitted,
  useIdentityCommit,
} from "./use-identity-commit";

export type DocumentIdentityBarProps = {
  projectId: string;
  editorWorkId: string | null;
  document: OpenDocument;
  mounted?: SpaceMountSummary | null;
  readOnly?: boolean;
  onCommitted: (
    documentId: string,
    next: IdentityCommitted,
    ownership: IdentityCommitOwnership,
  ) => void;
  onOpenExisting: (scheme: ProjectContextTreeScheme, path: string, owner: ContextOwner) => void;
};

export function DocumentIdentityBar({
  projectId,
  editorWorkId,
  document,
  mounted = null,
  readOnly: readOnlyDocument = false,
  onCommitted,
  onOpenExisting,
}: DocumentIdentityBarProps) {
  const workEnded = useTreeVersion().ended !== undefined;
  const { role: spaceRole } = useSpaceRole(projectId);
  const { editable: mountedEditable } = useMountEditable(projectId, mounted);
  const location = tabLocation(document);
  const readOnly = readOnlyDocument || (!mounted && location.scheme !== "home" && workEnded);
  const [fieldOpen, setFieldOpen] = useState(false);
  const { file, commit } = useIdentityCommit({
    projectId,
    document,
    editorWorkId: editorWorkId,
    onCommitted,
  });

  const mode = useReviewMode();
  const layout = useReviewLayout();
  const chosenLayout = useChosenReviewLayout();
  const fitsSide = useReviewFitsSide();
  const swapped = useReviewSideSwapped();
  const sideSwapped = mode !== null && layout === "side" && swapped;
  const draftItemKey = mode?.documentId === document.documentId ? mode.itemKey : null;
  const showChip =
    !mounted && !draftItemKey && !readOnly && location.provisional && location.scheme !== "uploads";
  const placementOpen = fieldOpen && showChip;
  const manuscriptState = useManuscriptState(projectId, document);
  const originals = useProjectOriginals(
    mounted?.targetSpaceId ?? projectId,
    document.kind !== "new",
  );
  const originalFile = document.kind !== "new" ? originals.get(document.documentId) : undefined;

  return (
    <>
      {mode ? (
        <>
          <DocumentSubheaderPortal>
            <ReviewSideHeader mode={mode} projectId={projectId} document={document} />
          </DocumentSubheaderPortal>
          <DocumentBottomDockPortal>
            <ReviewBar showNarrowTarget />
          </DocumentBottomDockPortal>
        </>
      ) : null}
      <PageNotice projectId={projectId} documentId={document.documentId} />
      <DocumentStatePortal>
        <div
          data-document-identity-row
          className="flex min-w-0 shrink items-center gap-1 text-xs text-muted-foreground"
        >
          {placementOpen ? (
            <IdentityPlacementField
              projectId={projectId}
              editorWorkId={editorWorkId}
              document={document}
              location={location}
              file={file}
              commit={commit}
              onExit={(reason) => {
                setFieldOpen(false);
                if (reason === "escape") focusEditorProse(document.documentId);
              }}
              onOpenExisting={onOpenExisting}
            />
          ) : null}
          {mounted ? (
            <>
              <MountedSpaceChip mounted={mounted} path={location.path} />
              <Chip kind="state" tone="neutral">
                {mountedEditable ? <Trans>Editable</Trans> : <Trans>Read-only</Trans>}
              </Chip>
            </>
          ) : location.scheme !== "home" && (spaceRole === "read" || spaceRole === "comment") ? (
            <Chip kind="state" tone="neutral">
              {spaceRole === "comment" ? <Trans>Comment only</Trans> : <Trans>Read-only</Trans>}
            </Chip>
          ) : null}
          <ManuscriptStateSlot state={manuscriptState} />
          <IdentityChipSlot
            projectId={projectId}
            document={document}
            mounted={mounted}
            show={showChip && !placementOpen}
            onChooseHome={() => setFieldOpen(true)}
          />
          <AgentFileState
            projectId={projectId}
            document={document}
            writable={!readOnly && !draftItemKey}
          />
          {originalFile ? (
            <OriginalFileChip documentId={document.documentId} filename={originalFile.filename} />
          ) : null}
          {mode && !sideSwapped ? (
            <span className="hidden min-w-0 shrink items-center gap-1 @[480px]:flex">
              <ReviewTargetPicker mode={mode} />
              <ArrowLeft className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            </span>
          ) : null}
          <DocumentVersionMenu
            projectId={projectId}
            document={document}
            onSelectLive={
              mode && layout === "side"
                ? () => {
                    if (mode.target !== "live") mode.retarget("live");
                    setReviewSideSwapped(!swapped);
                  }
                : undefined
            }
          />
          {mode && sideSwapped ? (
            <span className="hidden min-w-0 shrink items-center gap-1 @[480px]:flex">
              <ArrowRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />
              <ReviewTargetPicker mode={mode} />
            </span>
          ) : null}
          {mode && fitsSide ? (
            <IconButton
              size="xs"
              variant="quiet"
              label={chosenLayout === "side" ? t`Show inline` : t`Show side by side`}
              aria-pressed={chosenLayout === "side"}
              onClick={() => setReviewLayout(chosenLayout === "side" ? "inline" : "side")}
            >
              <Columns2 aria-hidden />
            </IconButton>
          ) : null}
          <ReviewChangesButton document={document} />
        </div>
      </DocumentStatePortal>
    </>
  );
}

function OriginalFileChip({ documentId, filename }: { documentId: string; filename: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Chip kind="state" tone="neutral" interactive asChild className="no-underline">
          <a href={documentOriginalUrl(documentId)} download={filename}>
            <FileDown className="size-3 shrink-0" aria-hidden />
            <span>
              <Trans>Original file</Trans>
            </span>
          </a>
        </Chip>
      </TooltipTrigger>
      <TooltipContent side="bottom">{filename}</TooltipContent>
    </Tooltip>
  );
}

function MountedSpaceChip({ mounted, path }: { mounted: SpaceMountSummary; path: string | null }) {
  const spaceName = mounted.targetName.trim() || mounted.name;
  const docPath = path?.replace(/^\/+/, "") ?? "";
  const href = projectAddressHref({
    projectId: mounted.targetSpaceId,
    destination: docPath
      ? { kind: "document", scheme: "space", path: docPath }
      : { kind: "editor" },
  });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Chip kind="state" tone="neutral" interactive asChild className="no-underline">
          <Link to={href} aria-label={t`Open in ${spaceName}`}>
            <Link2 className="size-3 shrink-0" aria-hidden />
            <span className="max-w-40 truncate">{spaceName}</span>
            <ArrowUpRight className="size-3 shrink-0 opacity-70" aria-hidden />
          </Link>
        </Chip>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        <Trans>Open in {spaceName}</Trans>
      </TooltipContent>
    </Tooltip>
  );
}

function IdentityChipSlot({
  projectId,
  document,
  mounted,
  show,
  onChooseHome,
}: {
  projectId: string;
  document: OpenDocument;
  mounted: SpaceMountSummary | null;
  show: boolean;
  onChooseHome: () => void;
}) {
  const deviceOnly = useDeviceOnly(projectId, document, mounted);
  if (!deviceOnly && !show) return null;
  return (
    <>
      {deviceOnly ? <DeviceOnlyChip /> : null}
      {show ? <ChooseHomeChip onClick={onChooseHome} /> : null}
    </>
  );
}

const DEVICE_ONLY_GRACE_MS = 2_000;

function useDeviceOnly(
  projectId: string,
  tab: OpenDocument,
  mounted: SpaceMountSummary | null,
): boolean {
  const accountId = useAccountId();
  const list = useTreeList(
    mounted
      ? { kind: "project", projectId: mounted.targetSpaceId }
      : tab.kind !== "new" && tab.scheme === "home"
        ? { kind: "account", userId: accountId }
        : { kind: "project", projectId },
  );
  const offline = list.snapshot?.status === "offline";
  const [sustained, setSustained] = useState(false);
  useEffect(() => {
    if (!offline) {
      setSustained(false);
      return;
    }
    const timer = window.setTimeout(() => setSustained(true), DEVICE_ONLY_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [offline]);
  return sustained;
}

const editorProse = (documentId: string) =>
  [
    ...document.querySelectorAll<HTMLElement>(
      `[data-context-editor-document-id="${escapeCssIdent(documentId)}"] [contenteditable="true"]`,
    ),
  ].find((prose) => !prose.closest("[inert]")) ?? null;

export function focusEditorProse(documentId: string, options?: FocusOptions): void {
  editorProse(documentId)?.focus(options);
}
