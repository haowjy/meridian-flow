/**
 * The files door: what dropping files on a document does.
 *
 * `LandingExtension` owns the caret, the hint and the event; this decides what
 * a file at a landing means. A picture goes through the picture lane and keeps
 * its behaviour. Any other file becomes a chip at the caret, a plain Markdown
 * link to a file that is uploading into `assets/` of the document's own
 * source. Files land in the order the drop lists them, each after the one
 * before; a run of chips is one edit, so one undo takes it back.
 *
 * A browser hides a dragged file's name until the drop, so the drag decides
 * from the types it can read, and the drop decides again from the files.
 */

import { t } from "@lingui/core/macro";
import { MAX_UPLOAD_BYTES } from "@meridian/contracts/protocol";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { uploadErrorMessage } from "@/client/api/upload-request";

import { type UploadRun, uploads } from "@/core/uploads/upload-store";
import { fileTooLargeMessage } from "@/lib/upload-limit";

import { anchorRange, type EditorAnchor, resolveAnchorIn } from "../anchors";
import { endUndoStep } from "../editor-history";
import { documentReferenceNode } from "../extensions/at-reference/document-link-insertion";
import { placeNodes } from "../extensions/reference-drop";
import { imageIngressStorage } from "../images/image-ingress-runtime";
import { insertImageFile } from "../images/image-uploads";
import { acceptsInlineImage, isImageFile } from "../images/image-workflow";
import type { DropDoor } from "../landing/drop-plan";
import { snapOutOfUnits } from "../landing/inline-snap";
import type { Landing } from "../landing/point-landing";
import { type FileDropHost, fileDropHost } from "./FileDropExtension";

type FileLike = Pick<File, "type" | "name">;

function isUnread(file: FileLike): boolean {
  // Firefox reports `application/x-moz-file` for a dragged file it will not describe.
  return file.name === "" && (file.type === "" || file.type === "application/x-moz-file");
}

function refuse(editor: Editor, message: string): void {
  const status = imageIngressStorage(editor)?.status;
  if (status) status.refuse(message);
  else fileDropHost(editor)?.onRefuse?.(message);
}

function readDroppedFiles(transfer: DataTransfer | null): {
  files: File[];
  hasFolder: boolean;
} {
  if (!transfer) return { files: [], hasFolder: false };
  const files: File[] = [];
  let hasFolder = false;
  for (const item of Array.from(transfer.items ?? [])) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      hasFolder = true;
    } else {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.length === 0 && !hasFolder && transfer.files.length > 0) {
    files.push(...Array.from(transfer.files));
  }
  return { files, hasFolder };
}

export const fileDropDoor: DropDoor = {
  lit(editor, on) {
    imageIngressStorage(editor)?.status.setDropActive(on);
  },

  plan(editor, landing, event, phase) {
    const host = fileDropHost(editor);
    const allowInlineImages = host?.inlineImages ?? true;
    const transfer = event.dataTransfer;
    const dropped = phase === "drop" ? readDroppedFiles(transfer) : null;
    if (dropped && dropped.files.length === 0 && !dropped.hasFolder) return null;
    const listed: FileLike[] =
      dropped?.files ??
      Array.from(transfer?.items ?? [])
        .filter((item) => item.kind === "file")
        .map((item) => ({ type: item.type, name: "" }));
    if (landing.kind === "source") return { kind: "refuse", hint: t`Can’t put a file inside code` };

    const picturesOnly =
      allowInlineImages &&
      listed.length > 0 &&
      listed.every((file) => !isUnread(file) && isImageFile(file));
    const at: Exclude<Landing, { kind: "source" }> =
      landing.kind === "inline"
        ? { kind: "inline", pos: snapOutOfUnits(editor.state.doc, landing.pos) }
        : landing;
    if (picturesOnly) {
      if (at.kind === "inline" && !acceptsInlineImage(editor.state.doc, at.pos))
        return { kind: "refuse", hint: t`Can’t drop here` };
      return {
        kind: "accept",
        pos: at.pos,
        commit: () => {
          if (dropped?.hasFolder) refuse(editor, t`Folders can’t be attached`);
          if (dropped && dropped.files.length > 0) void dropFiles(editor, dropped.files, at);
        },
      };
    }

    const probeUri = host?.uriFor("file") ?? ".meridian/uploads/file";
    const probe = documentReferenceNode(editor.state.schema, {
      label: "file",
      documentId: crypto.randomUUID(),
      uri: probeUri,
    });
    const placed = probe && placeNodes(editor.view, at, [probe]);
    if (!placed) return { kind: "refuse", hint: t`Can’t drop here` };
    return {
      kind: "accept",
      pos: placed.pos,
      commit: () => {
        if (dropped?.hasFolder) refuse(editor, t`Folders can’t be attached`);
        if (dropped && dropped.files.length > 0) void dropFiles(editor, dropped.files, at);
      },
    };
  },
};

function chipFor(
  editor: Editor,
  name: string,
  documentId: string,
  host: FileDropHost,
): PMNode | null {
  const uri = host.uriFor(name);
  if (!uri) return null;
  return documentReferenceNode(editor.state.schema, { label: name, documentId, uri });
}

type Reserved = { ok: true; name: string } | { ok: false; reason: unknown };

function sendRun(host: FileDropHost, documentId: string, file: File): UploadRun {
  return async (signal, onProgress) => {
    await host.send({ documentId, file, signal, onProgress });
  };
}

export function pickFileForUpload(onFile: (file: File) => void): void {
  const input = window.document.createElement("input");
  input.type = "file";
  input.hidden = true;
  const cleanup = () => input.remove();
  input.addEventListener("change", () => {
    const file = input.files?.[0];
    cleanup();
    if (file) onFile(file);
  });
  input.addEventListener("cancel", cleanup);
  // In the document while the chooser is open, out of it afterwards. A detached
  // input's click opens the chooser in Chrome and in nothing else.
  window.document.body.append(input);
  input.click();
}

export async function replaceFileChip(
  editor: Editor,
  chip: { from: number; to: number; ref: string | null },
  file: File,
): Promise<void> {
  const host = fileDropHost(editor);
  if (editor.isDestroyed || !editor.isEditable || !host) {
    refuse(editor, t`Couldn't upload`);
    return;
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    refuse(editor, fileTooLargeMessage());
    return;
  }
  // A peer may have edited while the file chooser was open: replace only the chip that was picked.
  const expected = editor.state.doc.resolve(chip.from).nodeAfter;
  if (expected?.type.name !== "reference" || expected.attrs.ref !== chip.ref) return;
  const pin = anchorRange(editor.state, chip);
  const documentId = crypto.randomUUID();
  let name: string;
  try {
    name = await host.reserve({ documentId, file });
  } catch (reason) {
    console.warn("[file-drop] replacement upload refused", reason);
    refuse(editor, uploadErrorMessage(reason, t`Couldn't upload`));
    return;
  }
  if (editor.isDestroyed || !editor.isEditable) return;
  const at = resolveAnchorIn(editor.state, pin);
  const current = at ? editor.state.doc.resolve(at.from).nodeAfter : null;
  if (!at || !current?.eq(expected)) return;
  const uri = host.uriFor(name);
  if (!uri) return;

  host.onBegin?.(documentId, file);
  uploads.begin(documentId, host.hostDocumentId, sendRun(host, documentId, file));
  host.onCommit?.();
  endUndoStep(editor.state);
  editor.view.dispatch(
    editor.state.tr.setNodeMarkup(at.from, undefined, {
      ...current.attrs,
      href: uri,
      ref: `doc:${documentId}`,
      label: name,
    }),
  );
  endUndoStep(editor.state);
}

/**
 * Each file in the order the drop lists them: pictures through their lane (when `inlineImages`
 * is enabled on the host), the rest as reference chips.
 *
 * A chip is inserted only after the server holds its upload (`host.reserve`): a second tab that
 * learns of the chip through the document must find the file already reserved, or it would be
 * told the file does not exist. The reserve also names the chip: the name the file takes now.
 * The drop point is carried through whatever the writer types meanwhile.
 */
export async function dropFiles(
  editor: Editor,
  files: readonly File[],
  landing: Landing,
): Promise<void> {
  const host = fileDropHost(editor);
  if (!editor.isEditable || landing.kind === "source") return;
  const allowInlineImages = host?.inlineImages ?? true;

  // The drop point is pinned in the shared document, which survives a peer's update; ProseMirror's
  // own mapping moves a point inside the range the update replaces to that range's edge.
  let kind = landing.kind;
  let pin: EditorAnchor = anchorRange(editor.state, { from: landing.pos, to: landing.pos });
  const pinAt = (pos: number) => {
    pin = anchorRange(editor.state, { from: pos, to: pos });
    kind = "inline";
  };
  const here = (): Exclude<Landing, { kind: "source" }> | null => {
    const found = resolveAnchorIn(editor.state, pin);
    return found && { kind, pos: found.from };
  };

  let run: Array<{ file: File; documentId: string; reserved: Promise<Reserved> }> = [];

  const flush = async () => {
    const entries = run;
    run = [];
    if (entries.length === 0 || !host) return;
    const outcomes = await Promise.all(entries.map(({ reserved }) => reserved));
    if (editor.isDestroyed) return;
    const ready: Array<{ node: PMNode; documentId: string; file: File }> = [];
    outcomes.forEach((outcome, index) => {
      const entry = entries[index];
      if (!entry) return;
      if (!outcome.ok) {
        console.warn("[file-drop] upload refused", outcome.reason);
        refuse(editor, uploadErrorMessage(outcome.reason, t`Couldn't upload`));
        return;
      }
      const node = chipFor(editor, outcome.name, entry.documentId, host);
      if (node) ready.push({ node, documentId: entry.documentId, file: entry.file });
    });
    if (ready.length === 0) return;
    const at = here();
    const placed =
      at &&
      placeNodes(
        editor.view,
        at,
        ready.map(({ node }) => node),
      );
    if (!placed) {
      refuse(editor, t`Can’t drop here`);
    } else {
      for (const { documentId, file } of ready) {
        host.onBegin?.(documentId, file);
        uploads.begin(documentId, host.hostDocumentId, sendRun(host, documentId, file));
      }
      host.onCommit?.();
      placed.commit(editor.view);
    }
    pinAt(editor.state.selection.from);
  };

  for (const file of files) {
    if (allowInlineImages && isImageFile(file)) {
      await flush();
      if (editor.isDestroyed) return;
      const at = here();
      if (!at) {
        refuse(editor, t`Can’t drop here`);
        continue;
      }
      insertImageFile(editor, file, at);
      pinAt(editor.state.selection.from);
      continue;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      refuse(editor, fileTooLargeMessage());
      continue;
    }
    if (!host) {
      refuse(editor, t`Can’t drop here`);
      continue;
    }
    const documentId = crypto.randomUUID();
    const reserved = host.reserve({ documentId, file }).then(
      (name): Reserved => ({ ok: true, name }),
      (reason: unknown): Reserved => ({ ok: false, reason }),
    );
    run.push({ file, documentId, reserved });
  }
  await flush();
}
