import { t } from "@lingui/core/macro";
import { documentRef, storedHref } from "@meridian/contracts";
import { classifyDocumentKind, searchableProsePath } from "@meridian/contracts/address";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import { sourceAddress } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import { FilePlus, NotebookPen } from "lucide-react";
import { useMemo, useState } from "react";
import { notifyFailure } from "@/components/app/failure-toast";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { Picker, PickerResults, PickerSearch, PickerSection } from "@/components/ui/picker";
import { commitLinkDraft, linkedDocumentName, mapLinkDraft } from "@/core/editor/links";
import { draftTreeVersion, LIVE_VERSION } from "@/core/project-tree/tree-version";
import type { TreeFile } from "@/core/project-tree/tree-view";
import { useCreateLinkedDocument } from "@/features/links/use-create-linked-document";
import { useOpenCreatedDocument } from "@/features/project/review-launch";
import { EditorPopover, useHeldAnchor } from "../chrome";
import { useEditorScope } from "../editor-scope";
import { useEditorLinkDestination } from "../surfaces/link/ProjectLinkRuntime";
import { type NotePickerRequest, useEditorCommentActions } from "./comment-actions-context";

export function NotePickerSurface({ editor }: { editor: Editor }) {
  const actions = useEditorCommentActions();
  if (!actions?.canAttachNote || !actions.notePicker) return null;
  return (
    <NotePicker editor={editor} request={actions.notePicker} close={actions.closeNotePicker} />
  );
}

function NotePicker({
  editor,
  request: { draft, at, folder },
  close,
}: {
  editor: Editor;
  request: NotePickerRequest;
  close: () => void;
}) {
  const { projectId, draftId } = useEditorScope();
  const open = useEditorLinkDestination();
  const openCreated = useOpenCreatedDocument(draftId);
  const version = draftId ? draftTreeVersion(draftId) : LIVE_VERSION;
  const { create, trees } = useCreateLinkedDocument(projectId, version);
  const { tree, isError } = trees[folder.scheme];
  const held = useHeldAnchor(editor, draft, mapLinkDraft, close);
  const [query, setQuery] = useState("");
  const notes = useMemo(
    () =>
      (tree?.files() ?? [])
        .filter(
          (file) =>
            file.editable &&
            file.schemaType === "document" &&
            classifyDocumentKind(file.path) === "note" &&
            searchableProsePath(file.path),
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
    [tree],
  );
  const typed = query.trim();
  const search = typed.toLocaleLowerCase();
  const name = linkedDocumentName(typed);
  const existing = name
    ? tree?.findPath(`${folder.folderPath}/${normalEntryName("document", name)}`)
    : null;
  const matches = notes.filter(
    (file) => file.entryId === existing?.entryId || file.path.toLocaleLowerCase().includes(search),
  );
  const createName = tree && !existing ? name : null;

  const attach = (documentId: string, uri: string, label: string, openNote: () => void) => {
    const current = held.current;
    if (!current) return;
    const href = storedHref({ kind: "document", uri }, "");
    const result = commitLinkDraft(editor, current, {
      text: current.text || label,
      href,
      ref: documentRef(documentId),
    });
    if (result !== "applied") {
      notifyFailure({ key: "attach-note", title: t`Couldn't attach note` });
      return;
    }
    close();
    openNote();
  };
  const pick = (file: TreeFile) =>
    attach(file.documentId, file.uri, file.name, () => {
      void open({ documentId: file.documentId, focus: true });
    });
  const createNote = (name: string) => {
    if (!held.current) return;
    const made = create({ ...folder, name });
    if (!made) {
      notifyFailure({ key: "create-note", title: t`Couldn't create note` });
      return;
    }
    const uri = sourceAddress(folder.scheme, made.path.replace(/^\/+/, "")).normalized;
    attach(made.node, uri, name, () => {
      void openCreated(
        {
          documentId: made.node,
          contextLocation: { scheme: folder.scheme, path: made.path },
          documentName: name,
        },
        async () => {
          await open({ documentId: made.node, focus: true });
        },
      );
    });
  };
  const first = matches.find((file) => file.entryId === existing?.entryId) ?? matches[0];

  return (
    <EditorPopover
      editor={editor}
      id="note-picker"
      at={at}
      open
      onOpenChange={(next) => {
        if (!next) close();
      }}
      className="w-80"
    >
      <Picker label={t`Attach note`} busy={!tree && !isError}>
        <PickerSearch
          label={t`Find or name a note`}
          value={query}
          onChange={setQuery}
          onSubmit={
            typed && first
              ? () => pick(first)
              : createName
                ? () => createNote(createName)
                : undefined
          }
        />
        <PickerResults>
          <PickerSection
            state={
              !tree ? (
                <ListLine status>{isError ? t`Couldn't load notes.` : t`Loading notes…`}</ListLine>
              ) : matches.length === 0 && !createName ? (
                <ListLine status>{typed ? t`No matching notes.` : t`No notes yet.`}</ListLine>
              ) : undefined
            }
          >
            {matches.map((file) => (
              <li key={file.documentId}>
                <ListRow
                  density="menu"
                  leading={<NotebookPen aria-hidden className="size-4" />}
                  title={file.name}
                  detail={file.path.slice(0, file.path.lastIndexOf("/")).replace(/^\/+/, "")}
                  onOpen={() => pick(file)}
                />
              </li>
            ))}
            {createName ? (
              <li>
                <ListRow
                  density="menu"
                  leading={<FilePlus aria-hidden className="size-4" />}
                  title={t`Create “${createName}”`}
                  detail={folder.folderPath}
                  onOpen={() => createNote(createName)}
                />
              </li>
            ) : null}
          </PickerSection>
        </PickerResults>
      </Picker>
    </EditorPopover>
  );
}
