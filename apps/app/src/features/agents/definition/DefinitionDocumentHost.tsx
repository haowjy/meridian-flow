import { agentsFileOf, agentsLocationOf } from "@meridian/contracts/agents";
import { sourceAddress } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isMap, isScalar, parseDocument } from "yaml";
import { useAccountId } from "@/client/account/account-context";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { endUndoStep } from "@/core/editor/editor-history";
import { FIELD_WRITE_META } from "@/core/editor/extensions/source-prefix-fold";
import { useReviewMode } from "@/features/draft-review/review-mode";
import { DocumentToolbarPortal } from "@/features/editor/document-state-slot";
import { EditorView, type EditorViewProps } from "@/features/editor/EditorView";
import { loadMars } from "@/lib/mars-schema";
import { agentFrontmatterTemplate } from "../agent-file-template";
import { findingsOfFile } from "../findings";
import { packageFolderOf, statusOf } from "../package-save";
import { DefinitionFields, DefinitionFieldsSkeleton } from "./DefinitionFields";
import { DefinitionUnreadableNotice } from "./DefinitionUnreadableNotice";
import { DefinitionViewToggle } from "./DefinitionViewToggle";
import {
  type DefinitionKind,
  definitionReading,
  frontmatterBlock,
  useDefinitionReading,
} from "./definition-reading";
import { unreadableNoticeOf, useDefinitionView } from "./definition-view";
import { ImportedFileHeader } from "./ImportedFileHeader";

export type DefinitionTarget = {
  kind: DefinitionKind;
  slug: string;
  level: "project" | "user";
  levelPath: string;
  scheme: "space" | "home";
  treePath: string;
};

export function definitionTargetOf(scheme: string, path: string): DefinitionTarget | null {
  if (scheme !== "space" && scheme !== "home") return null;
  const at = agentsLocationOf(sourceAddress(scheme, path));
  if (!at) return null;
  const file = agentsFileOf(at.path);
  if (!file) return null;
  return {
    kind: file.kind,
    slug: file.slug,
    level: at.level,
    levelPath: at.path,
    scheme,
    treePath: path,
  };
}

function findFrontmatterKeyOffset(text: string, bodyStart: number, key: string): number | null {
  const { start, block } = frontmatterBlock(text, bodyStart);
  const doc = parseDocument(block, { keepSourceTokens: true });
  if (doc.contents && isMap(doc.contents)) {
    for (const pair of doc.contents.items) {
      if (isScalar(pair.key) && String(pair.key.value) === key && pair.key.range) {
        return start + pair.key.range[0];
      }
    }
  }
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const lineMatch = new RegExp(`^['"]?${escaped}['"]?\\s*:`, "m").exec(block);
  return lineMatch ? start + lineMatch.index : null;
}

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
  const pendingRevealKeyRef = useRef<string | null>(null);

  useEffect(() => {
    void loadMars();
  }, []);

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

  // Move caret to the revealed key once the fold is removed in Source view.
  useEffect(() => {
    const key = pendingRevealKeyRef.current;
    if (!key || !editor || editor.isDestroyed || view.fold !== null) return;
    pendingRevealKeyRef.current = null;
    const node = editor.state.doc.firstChild;
    if (node?.type.name !== "code_block") return;
    const current = definitionReading(target.kind, target.slug, node);
    if (current?.bodyStart == null || current.bodyStart === 0) {
      editor.view.focus();
      return;
    }
    const offset = findFrontmatterKeyOffset(node.textContent, current.bodyStart, key);
    if (offset === null) return;
    const pos = Math.min(editor.state.doc.content.size, offset + 1);
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, pos)).scrollIntoView(),
    );
    editor.view.focus();
  }, [editor, target.kind, target.slug, view.fold]);

  const revealKey = useCallback(
    (key: string) => {
      pendingRevealKeyRef.current = key;
      view.showSource();
    },
    [view.showSource],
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
          scheme={target.scheme}
          path={target.treePath}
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
              onRevealKey={revealKey}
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
      revealKey,
      status,
      target.kind,
      target.scheme,
      target.slug,
      target.treePath,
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

  const inSource = !(
    view.effectiveKind === "fields" ||
    view.effectiveKind === "fields-held" ||
    (view.effectiveKind === "pending" && view.preference === "fields")
  );

  const bodyStyle =
    view.effectiveKind === "fields" || view.effectiveKind === "fields-held" ? "reading" : "source";

  return (
    <>
      {editorProps.active ? (
        <DocumentToolbarPortal tone={inReview ? "review" : "default"}>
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
        bodyStyle={bodyStyle}
        lead={lead}
        extraNotices={extraNotices}
        onEditor={setEditor}
      />
    </>
  );
}
