import type { Editor } from "@tiptap/core";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { usePaintPending } from "@/components/app/PaintHold";
import { endUndoStep } from "@/core/editor/editor-history";
import { refreshMarkdownLivePreview } from "@/core/editor/extensions/markdown-live-preview";
import {
  FIELD_WRITE_META,
  refreshSourcePrefixFold,
} from "@/core/editor/extensions/source-prefix-fold";
import { useReviewMode } from "@/features/draft-review/review-mode";
import { DocumentToolbarPortal } from "@/features/editor/document-state-slot";
import { EditorView, type EditorViewProps } from "@/features/editor/EditorView";
import { loadedMars, loadMars } from "@/lib/mars-schema";
import { agentFrontmatterTemplate } from "../agent-file-template";
import { findingsOfFile } from "../findings";
import { packageFolderOf, statusOf } from "../package-save";
import { DefinitionFields, DefinitionFieldsSkeleton } from "./DefinitionFields";
import { DefinitionUnreadableNotice } from "./DefinitionUnreadableNotice";
import { DefinitionViewToggle } from "./DefinitionViewToggle";
import { definitionReading, useDefinitionReading } from "./definition-reading";
import type { DefinitionTarget } from "./definition-target";
import { unreadableNoticeOf, useDefinitionView } from "./definition-view";
import { ImportedFileHeader } from "./ImportedFileHeader";

export { type DefinitionTarget, definitionTargetOf } from "./definition-target";

// Start loading Mars as soon as this chunk executes, before any effect runs.
void loadMars();

export function DefinitionEditorView({
  projectId,
  target,
  editorProps,
}: {
  projectId: string;
  target: DefinitionTarget;
  editorProps: EditorViewProps;
}) {
  const accountId = useAccountId();
  const reviewMode = useReviewMode();
  const inReview = reviewMode?.documentId === editorProps.documentId;
  const [editor, setEditor] = useState<Editor | null>(null);
  const hadMarsRef = useRef(Boolean(loadedMars()));

  const reading = useDefinitionReading(editor, target.kind, target.slug);
  const text = editor?.state.doc.firstChild?.textContent ?? "";

  const view = useDefinitionView({
    accountId,
    kind: target.kind,
    slug: target.slug,
    text,
    reading,
    inReview,
  });

  // When Mars finishes loading after editor mount, refresh the fold and live preview
  // synchronously before paint so the frontmatter never flashes unfolded.
  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (reading !== null && !hadMarsRef.current) {
      hadMarsRef.current = true;
      refreshSourcePrefixFold(editor);
      refreshMarkdownLivePreview(editor);
    }
  }, [editor, reading]);

  const pendingFields =
    !inReview &&
    view.preference === "fields" &&
    view.state.kind === "pending" &&
    (!loadedMars() || text.length > 0);

  usePaintPending(pendingFields);

  const filesQuery = useAgentFiles(projectId);
  const pkg = useMemo(
    () => ({ level: target.level, folder: packageFolderOf(target.levelPath) }),
    [target.level, target.levelPath],
  );
  const status = statusOf(filesQuery?.packages, pkg);
  const editedFromUpstream =
    filesQuery?.files.some(
      ({ level, path, upstream }) =>
        level === target.level && path === target.levelPath && upstream === "edited",
    ) ?? false;
  const fileFindings = useMemo(
    () => findingsOfFile(status?.findings ?? [], target.levelPath.slice(pkg.folder.length)),
    [pkg.folder.length, status?.findings, target.levelPath],
  );

  const addSettings = useCallback(async () => {
    if (!editor || editor.isDestroyed || !editor.isEditable) return;
    const frontmatter = await agentFrontmatterTemplate(target.kind, target.slug);
    if (editor.isDestroyed || !editor.isEditable) return;
    const node = editor.state.doc.firstChild;
    if (node?.type.name !== "code_block") return;
    const current = definitionReading(target.kind, target.slug, node);
    if (!unreadableNoticeOf(current)?.missingFrontmatter) return;
    endUndoStep(editor.state);
    editor.view.dispatch(
      editor.state.tr.insertText(frontmatter, 1).setMeta(FIELD_WRITE_META, true),
    );
    endUndoStep(editor.state);
    const updated = editor.state.doc.firstChild;
    if (updated) {
      view.enterFieldsIfReadable(definitionReading(target.kind, target.slug, updated));
    }
  }, [editor, target.kind, target.slug, view.enterFieldsIfReadable]);

  const notice =
    !inReview && view.state.kind !== "pending" && text.length > 0
      ? unreadableNoticeOf(reading)
      : null;

  const lead = useCallback(
    (mountedEditor: Editor, effectiveEditable: boolean) => {
      if (inReview) return null;
      if (view.state.kind === "pending") {
        return view.preference === "fields" ? <DefinitionFieldsSkeleton /> : null;
      }
      const origin = status?.import ? (
        <ImportedFileHeader
          projectId={projectId}
          status={status}
          documentId={editorProps.documentId}
          upstreamPath={target.levelPath}
          editedFromUpstream={editedFromUpstream}
          pkg={pkg}
          editable={effectiveEditable}
        />
      ) : null;
      if (view.state.kind === "fields" || view.state.kind === "fields-held") {
        return (
          <>
            {origin}
            <DefinitionFields
              projectId={projectId}
              editor={mountedEditor}
              kind={target.kind}
              slug={target.slug}
              reading={view.state.reading}
              filesQuery={filesQuery}
              fileFindings={fileFindings}
              editable={effectiveEditable}
              held={view.state.kind === "fields-held"}
            />
          </>
        );
      }
      return origin;
    },
    [
      editorProps.documentId,
      editedFromUpstream,
      pkg,
      target.levelPath,
      fileFindings,
      filesQuery,
      inReview,
      projectId,
      status,
      target.kind,
      target.slug,
      view.preference,
      view.state,
    ],
  );

  const extraNotices = useCallback(
    (_mountedEditor: Editor, effectiveEditable: boolean) => {
      if (!notice) return null;
      const isHeld = view.state.kind === "fields-held";
      return (
        <DefinitionUnreadableNotice
          notice={notice}
          tone={isHeld ? "soft" : "destructive"}
          canAddSettings={effectiveEditable}
          onShowSource={isHeld ? view.showSource : undefined}
          onAddSettings={notice.missingFrontmatter ? () => void addSettings() : undefined}
        />
      );
    },
    [addSettings, notice, view.showSource, view.state.kind],
  );

  const inFieldsPresentation =
    view.effectiveKind === "fields" ||
    view.effectiveKind === "fields-held" ||
    (view.effectiveKind === "pending" && view.preference === "fields");

  const inSource = !inFieldsPresentation;
  const bodyStyle = inFieldsPresentation ? "reading" : "raw";

  return (
    <>
      {editorProps.active ? (
        <DocumentToolbarPortal>
          <DefinitionViewToggle
            inSource={inSource}
            canReturnToFields={view.readable}
            draftReview={inReview}
            onToggle={() => view.selectView(inSource ? "fields" : "source")}
          />
        </DocumentToolbarPortal>
      ) : null}
      <EditorView
        {...editorProps}
        fold={view.fold}
        livePreview={inFieldsPresentation}
        bodyStyle={bodyStyle}
        paintPending={pendingFields}
        lead={lead}
        extraNotices={extraNotices}
        onEditor={setEditor}
      />
    </>
  );
}
