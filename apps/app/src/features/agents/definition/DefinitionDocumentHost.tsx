import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { mdxCodec } from "@meridian/markup";
import { splitFrontmatter } from "@meridian/markup/frontmatter";
import { isEmptyDocument } from "@meridian/prosemirror-schema";
import type { Editor } from "@tiptap/core";
import { useEditorState } from "@tiptap/react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { CopyIconButton } from "@/components/app/CopyTextButton";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { endUndoStep } from "@/core/editor/editor-history";
import { addPropertyToTransaction } from "@/core/editor/extensions/Frontmatter";
import { FrontmatterFormContext } from "@/core/editor/extensions/FrontmatterNodeView";
import { clipboardLinkScope } from "@/core/editor/links";
import { roomSchema } from "@/core/editor/room-content";
import { DocumentToolbarLeadingPortal } from "@/features/editor/document-state-slot";
import { EditorView, type EditorViewProps } from "@/features/editor/EditorView";
import { loadedMars, loadMars } from "@/lib/mars-schema";
import { agentFrontmatterTemplate } from "../agent-file-template";
import { findingsOfFile } from "../findings";
import { packageFolderOf, statusOf } from "../package-reference";
import { AgentPropertiesContext, DefinitionFields } from "./DefinitionFields";
import type { DefinitionTarget } from "./definition-target";
import { ImportedFileHeader } from "./ImportedFileHeader";

export function DefinitionEditorView({
  projectId,
  target,
  editorProps,
}: {
  projectId: string;
  target: DefinitionTarget;
  editorProps: EditorViewProps;
}) {
  const [editor, setEditor] = useState<Editor | null>(null);
  const [ready, setReady] = useState(() => Boolean(loadedMars()));
  const [failure, setFailure] = useState<{ error: unknown }>();
  useEffect(() => {
    void loadMars().then(
      () => setReady(true),
      (error) => setFailure({ error }),
    );
  }, []);
  const filesQuery = useAgentFiles(projectId);
  const pkg = useMemo(
    () => ({ level: target.level, folder: packageFolderOf(target.levelPath) }),
    [target.level, target.levelPath],
  );
  const status = statusOf(filesQuery?.packages, pkg);
  const file = filesQuery?.files.find(
    ({ level, path }) => level === target.level && path === target.levelPath,
  );
  const editedFromUpstream = file?.upstream === "edited";
  const fileFindings = useMemo(
    () => findingsOfFile(status?.findings ?? [], target.levelPath.slice(pkg.folder.length)),
    [pkg.folder.length, status?.findings, target.levelPath],
  );
  const properties = useMemo(
    () => ({ projectId, target, filesQuery, fileFindings }),
    [projectId, target, filesQuery, fileFindings],
  );

  const lead = useCallback(
    (_editor: Editor, editable: boolean) =>
      status?.import ? (
        <ImportedFileHeader
          projectId={projectId}
          status={status}
          documentId={editorProps.documentId}
          upstreamPath={target.levelPath}
          editedFromUpstream={editedFromUpstream}
          pkg={pkg}
          editable={editable}
        />
      ) : null,
    [projectId, status, editorProps.documentId, target.levelPath, editedFromUpstream, pkg],
  );

  const extraNotices = useCallback(
    (editor: Editor, editable: boolean) => (
      <MissingProperties editor={editor} editable={editable} target={target} />
    ),
    [target],
  );
  if (failure) throw failure.error;
  return (
    <AgentPropertiesContext.Provider value={properties}>
      <FrontmatterFormContext.Provider value={DefinitionFields}>
        {editor && editorProps.active ? (
          <DocumentToolbarLeadingPortal>
            <RawDocument editor={editor} />
          </DocumentToolbarLeadingPortal>
        ) : null}
        <EditorView
          {...editorProps}
          paintPending={!ready}
          lead={status?.import ? lead : null}
          extraNotices={extraNotices}
          onEditor={setEditor}
        />
      </FrontmatterFormContext.Provider>
    </AgentPropertiesContext.Provider>
  );
}

function MissingProperties({
  editor,
  editable,
  target,
}: {
  editor: Editor;
  editable: boolean;
  target: DefinitionTarget;
}) {
  const hasBlock = useEditorState({
    editor,
    selector: ({ editor }) => editor.state.doc.firstChild?.type.name === "frontmatter",
  });
  if (hasBlock || !editable) return null;
  return (
    <Button
      variant="quiet"
      size="xs"
      onClick={async () => {
        const { frontmatter } = splitFrontmatter(
          await agentFrontmatterTemplate(target.kind, target.slug),
        );
        if (
          !frontmatter ||
          editor.isDestroyed ||
          !editor.isEditable ||
          editor.state.doc.firstChild?.type.name === "frontmatter"
        )
          return;
        const { state } = editor;
        const tr = state.tr;
        if (!addPropertyToTransaction(tr)) return;
        const yaml = frontmatter.text.replace(/\r?\n$/, "");
        if (yaml) tr.insertText(yaml, 1);
        endUndoStep(editor.state);
        editor.view.dispatch(tr);
        endUndoStep(editor.state);
      }}
    >
      <Trans>Add settings</Trans>
    </Button>
  );
}

let rawCodec: ReturnType<typeof mdxCodec> | undefined;
function RawDocument({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="quiet" size="xs">
          <Trans>Raw</Trans>
        </Button>
      </DialogTrigger>
      {open ? (
        <DialogContent className="flex min-h-0 flex-col" size="viewer" aria-describedby={undefined}>
          <RawText editor={editor} />
        </DialogContent>
      ) : null}
    </Dialog>
  );
}

function RawText({ editor }: { editor: Editor }) {
  const doc = useEditorState({ editor, selector: ({ editor }) => editor.state.doc });
  const text = useMemo(() => {
    const blocks = doc.content.content;
    if (isEmptyDocument(blocks)) return "";
    rawCodec ??= mdxCodec({ schema: roomSchema() });
    return rawCodec.serialize([...blocks], clipboardLinkScope(editor.state));
  }, [editor, doc]);
  return (
    <>
      <div className="flex items-center gap-2 pr-8">
        <DialogTitle>
          <Trans>Raw Markdown</Trans>
        </DialogTitle>
        <CopyIconButton text={text} label={t`Copy Markdown`} />
      </div>
      <pre className="min-h-0 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] font-mono text-xs leading-relaxed">
        {text}
      </pre>
    </>
  );
}
