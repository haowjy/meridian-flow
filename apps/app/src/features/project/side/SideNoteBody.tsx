import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { ArrowUpRight, Loader2 } from "lucide-react";
import {
  type KeyboardEvent as ReactKeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { placeTab } from "@/client/project-shell/open-document-from-file";
import { ownerOfSource, useProjectTrees } from "@/client/query/useProjectTrees";
import type { OpenDocument } from "@/client/stores";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { DocumentHost } from "../context/DocumentHost";
import {
  useDescribeProjectDocument,
  useOpenProjectDocument,
} from "../context/open-project-document";
import { focusHostChapter, useOptionalSideNotes } from "./side-notes-context";

function noteFolderLabel(document: OpenDocument | null): string | null {
  if (!document || document.kind === "new") return null;
  const parts = document.path.split("/").filter(Boolean);
  const ctxIdx = parts.lastIndexOf(".context");
  if (ctxIdx > 0) return parts.slice(0, ctxIdx).join(" / ");
  if (parts.length > 1) return parts.slice(0, -1).join(" / ");
  return null;
}

export function SideNoteBody({
  projectId,
  editorWorkId,
  visible,
}: {
  projectId: string;
  editorWorkId: string | null;
  visible: boolean;
}) {
  const sideNotes = useOptionalSideNotes();
  const trees = useProjectTrees(projectId);
  const describeDocument = useDescribeProjectDocument(projectId);
  const openDocument = useOpenProjectDocument(projectId);
  const [retryCount, setRetryCount] = useState(0);

  const activeId = sideNotes?.selectedId ?? null;
  const activeEntry = sideNotes?.notes.find((note) => note.documentId === activeId) ?? null;

  const syncDocument = useMemo<OpenDocument | null>(() => {
    if (!activeId) return null;
    const found = trees.find(activeId);
    if (!found) return null;
    const placed = placeTab(
      { scheme: found.source.scheme, file: found.file, owner: ownerOfSource(found.source) },
      trees.isComplete,
    );
    return placed.kind === "projected" ? placed.document : null;
  }, [activeId, trees]);

  const [described, setDescribed] = useState<{
    documentId: string;
    document: OpenDocument | null;
    done: boolean;
  } | null>(null);

  useEffect(() => {
    if (!activeId || syncDocument) {
      setDescribed(null);
      return;
    }
    let cancelled = false;
    void describeDocument(activeId, editorWorkId ?? undefined).then(
      (doc) => {
        if (!cancelled) setDescribed({ documentId: activeId, document: doc, done: true });
      },
      () => {
        if (!cancelled) setDescribed({ documentId: activeId, document: null, done: true });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [activeId, describeDocument, editorWorkId, syncDocument, retryCount]);

  const activeDocument =
    syncDocument ?? (described?.documentId === activeId ? described.document : null);
  const activeFailed =
    !syncDocument && described?.documentId === activeId && described.done && !described.document;

  const title = useMemo(() => {
    if (!activeId) return t`Note`;
    const found = trees.find(activeId);
    if (found?.file.name) return found.file.name;
    if (activeDocument?.name) return activeDocument.name;
    if (activeEntry?.title) return activeEntry.title;
    return t`Note`;
  }, [activeDocument?.name, activeEntry?.title, activeId, trees]);

  const folderLabel = useMemo(() => noteFolderLabel(activeDocument), [activeDocument]);

  const handleOpenInTab = useCallback(() => {
    if (!sideNotes || !activeId) return;
    const id = activeId;
    sideNotes.closeNote(id);
    void openDocument({
      documentId: id,
      workId: editorWorkId ?? undefined,
    });
  }, [activeId, editorWorkId, openDocument, sideNotes]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.key !== "Escape" || !sideNotes?.hostDocumentId) return;
      const target = event.target instanceof Element ? event.target : null;
      const inProse = Boolean(target?.closest(".ProseMirror"));
      const popupOpen = Boolean(
        document.querySelector('[role="menu"], [role="listbox"], [role="dialog"]'),
      );
      if (popupOpen) return;
      if (event.defaultPrevented && !inProse) return;
      event.preventDefault();
      event.stopPropagation();
      focusHostChapter(sideNotes.hostDocumentId);
    },
    [sideNotes?.hostDocumentId],
  );

  if (!activeId) return null;

  return (
    <section
      role="tabpanel"
      aria-label={title}
      data-side-note-body={activeId}
      onKeyDown={handleKeyDown}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3">
        <span
          className="min-w-0 truncate text-xs text-muted-foreground"
          title={folderLabel ?? title}
        >
          {folderLabel ?? title}
        </span>
        <IconButton size="sm" label={t`Open in tab`} onClick={handleOpenInTab}>
          <ArrowUpRight aria-hidden />
        </IconButton>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {activeDocument ? (
          <DocumentHost
            key={activeDocument.documentId}
            projectId={projectId}
            document={activeDocument}
            place="side"
            visible={visible}
            presentation="desktop"
            editorWorkId={editorWorkId}
            embedded
          />
        ) : activeFailed ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center">
            <p className="text-xs text-muted-foreground">
              <Trans>Couldn&apos;t open this.</Trans>
            </p>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => setRetryCount((count) => count + 1)}
            >
              <Trans>Retry</Trans>
            </Button>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden />
            <span className="sr-only">
              <Trans>Opening note…</Trans>
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
