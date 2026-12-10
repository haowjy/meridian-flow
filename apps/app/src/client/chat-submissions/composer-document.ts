import { t } from "@lingui/core/macro";
import { storedHref } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type {
  SubmittedReference,
  UploadIntakeResult,
  UserMessageBlock,
} from "@meridian/contracts/protocol";
import { classifyFiletype, sourcePathOf } from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import { decodeWorkHandle } from "@meridian/contracts/works";
import { formatMarkdownLink } from "@meridian/markup/links";
import {
  imageCapable,
  type MessageSkill,
  type RestorableReference,
  referenceSpelling,
  serializeMessageDoc,
} from "@meridian/thread-client";
import type { Editor, JSONContent } from "@tiptap/core";
import { getSchema, mergeAttributes, Node } from "@tiptap/core";
import type { Selection } from "@tiptap/pm/state";
import { Plugin, Selection as PMSelection, TextSelection } from "@tiptap/pm/state";
import { Transform } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import type {
  AuthoritativeReference,
  DocumentReference,
  ReferenceTerminalRow,
  StableReferenceAuthority,
} from "@/core/completion";
import { referenceUriForAuthority } from "@/core/completion";
import {
  clipboardLinkAddress,
  internalClipboardTarget,
  LINK_ADDRESS_ATTRIBUTE,
} from "@/core/editor/links";
import { type UploadState, uploads } from "@/core/uploads/upload-store";

export type ComposerDraftRevision = number;
export type ComposerSelection = Readonly<{ anchor: number; head: number }>;
export type ComposerOwnedUpload = Readonly<{
  intakeId: string;
  documentId: string;
  uri: UploadIntakeResult["uri"];
}>;
export type ComposerDraftSnapshot = Readonly<{
  revision: ComposerDraftRevision;
  doc: JSONContent;
  selection: ComposerSelection;
  ownedUploads: readonly ComposerOwnedUpload[];
}>;
export type ComposerDraftChange = Readonly<{
  snapshot: ComposerDraftSnapshot;
  hasContent: boolean;
}>;
export type ComposerSubmitEnvelope = Readonly<{
  submissionId: string;
  acceptedRevision: ComposerDraftRevision;
  text: string;
  blocks: readonly UserMessageBlock[];
  references: readonly SubmittedReference[];
  draft: ComposerDraftSnapshot;
  activatedSkillSlugs: readonly string[];
}>;

type ComposerDocumentReferenceAttrs = DocumentReference &
  Extract<RestorableReference, { kind: "document" }> & {
    upload: ComposerOwnedUpload | null;
  };
export type ComposerReferenceAttrs =
  | ComposerDocumentReferenceAttrs
  | Extract<RestorableReference, { kind: "folder" }>;
export type ComposerPendingUploadAttrs = { intakeId: string; name: string };
export type ComposerSkillAttrs = MessageSkill;

// Clipboard metadata is untrusted; turn admission must authorize reference identity
function parseClipboardReference(raw: string | null): ComposerReferenceAttrs | null {
  if (!raw) return null;
  let value: Record<string, unknown>;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.uri !== "string" ||
    typeof value.label !== "string" ||
    (value.displayText !== undefined && typeof value.displayText !== "string")
  )
    return null;
  const shared = {
    label: value.label,
    ...(value.displayText !== undefined ? { displayText: value.displayText as string } : {}),
  };
  if (value.kind === "folder") {
    const folderId = parseRequestId(value.folderId);
    const uri = parseToolAddress(value.uri);
    if (!folderId || !uri || !sourcePathOf(uri)?.path || uri.normalized !== value.uri) return null;
    return { kind: "folder", folderId, uri: uri.normalized, ...shared };
  }
  if (
    value.kind !== "document" ||
    typeof value.fileType !== "string" ||
    typeof value.imageCapable !== "boolean"
  )
    return null;
  const documentId = parseRequestId(value.documentId);
  const authority = parseAuthority(value.authority);
  if (!documentId || !authority) return null;
  const uri = referenceUriForAuthority(value.uri, authority);
  const classification = classifyFiletype(value.fileType);
  if (!uri || classification.kind === "unknown") return null;
  return {
    kind: "document",
    documentId,
    authority,
    uri,
    fileType: value.fileType as DocumentReference["fileType"],
    ...shared,
    upload: null,
    imageCapable: imageCapable(value.fileType),
  };
}

function parseAuthority(raw: unknown): StableReferenceAuthority | null {
  if (!raw || typeof raw !== "object") return null;
  const rawAuthority = raw as Record<string, unknown>;
  switch (rawAuthority.kind) {
    case "user": {
      const userId = parseRequestId(rawAuthority.userId);
      return userId ? { kind: "user", userId } : null;
    }
    case "project": {
      const projectId = parseRequestId(rawAuthority.projectId);
      return projectId ? { kind: "project", projectId } : null;
    }
    case "work": {
      const projectId = parseRequestId(rawAuthority.projectId);
      const workId = parseRequestId(rawAuthority.workId);
      const workHandle =
        rawAuthority.workHandle === null
          ? null
          : typeof rawAuthority.workHandle === "string"
            ? decodeWorkHandle(rawAuthority.workHandle)
            : null;
      if (!projectId || !workId || (rawAuthority.workHandle !== null && !workHandle)) return null;
      return { kind: "work", projectId, workId, workHandle };
    }
    case "lineage": {
      const projectId = parseRequestId(rawAuthority.projectId);
      const rootThreadId = parseRequestId(rawAuthority.rootThreadId);
      const rootThreadRef = rawAuthority.rootThreadRef;
      if (!projectId || !rootThreadId || typeof rootThreadRef !== "string") return null;
      return { kind: "lineage", projectId, rootThreadId, rootThreadRef };
    }
    case "chat": {
      const projectId = parseRequestId(rawAuthority.projectId);
      const chatId = parseRequestId(rawAuthority.chatId);
      const chatRef = rawAuthority.chatRef;
      if (!projectId || !chatId || (chatRef !== null && typeof chatRef !== "string")) return null;
      return { kind: "chat", projectId, chatId, chatRef };
    }
    default:
      return null;
  }
}

/** A row the picker chose; one matched through an alias keeps the alias as the chip's text. */
export function pickedRowAttrs(row: ReferenceTerminalRow): ComposerReferenceAttrs {
  const attrs = pickedReferenceAttrs(
    row.action.reference,
    row.kind === "file" ? row.fileKind : null,
  );
  return row.kind === "file" && row.alias ? { ...attrs, displayText: row.alias } : attrs;
}

export function pickedReferenceAttrs(
  reference: AuthoritativeReference,
  fileKind: "document" | "asset" | null,
): ComposerReferenceAttrs {
  if (reference.kind === "folder") return reference;
  return {
    ...reference,
    imageCapable: fileKind === "asset" && imageCapable(reference.fileType),
    upload: null,
  };
}

function parseClipboardSkill(raw: string | null): ComposerSkillAttrs | null {
  if (!raw) return null;
  let value: ComposerSkillAttrs;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.slug !== "string" ||
    typeof value.name !== "string" ||
    typeof value.description !== "string" ||
    !value.slug
  )
    return null;
  return { slug: value.slug, name: value.name, description: value.description };
}

export const ComposerReferenceNode = Node.create({
  name: "composerReference",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    reference: {
      default: null,
      rendered: false,
      parseHTML: (element) =>
        parseClipboardReference(element.getAttribute("data-composer-reference")),
    },
  }),
  parseHTML: () => [
    {
      tag: "span[data-composer-reference]",
      getAttrs: (element) =>
        parseClipboardReference(element.getAttribute("data-composer-reference")) ? {} : false,
    },
  ],
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          decorations(state) {
            const { from, to, empty } = state.selection;
            if (empty) return null;
            const decorations: Decoration[] = [];
            state.doc.nodesBetween(from, to, (node, pos) => {
              if (
                node.type.name === "composerReference" &&
                from <= pos &&
                pos + node.nodeSize <= to
              ) {
                decorations.push(
                  Decoration.node(pos, pos + node.nodeSize, { "data-selected": "" }),
                );
              }
            });
            return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null;
          },
          transformPastedHTML(html) {
            const container = document.createElement("div");
            container.innerHTML = html;
            for (const element of container.querySelectorAll("[data-meridian-link]")) {
              if (parseClipboardReference(element.getAttribute("data-composer-reference")))
                continue;
              const target =
                clipboardLinkAddress(element.getAttribute(LINK_ADDRESS_ATTRIBUTE)) ??
                internalClipboardTarget(element.getAttribute("data-meridian-link"));
              if (!target) continue;
              element.replaceWith(
                document.createTextNode(formatMarkdownLink(element.textContent ?? target, target)),
              );
            }
            return container.innerHTML;
          },
        },
      }),
    ];
  },
  renderText: ({ node }) => referenceSpelling(node.attrs.reference as ComposerReferenceAttrs),
  renderHTML: ({ node, HTMLAttributes }) => {
    const value = node.attrs.reference as ComposerReferenceAttrs;
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-composer-reference": JSON.stringify(
          value.kind === "document" ? { ...value, upload: null } : value,
        ),
        "data-meridian-link": storedHref({ kind: value.kind, uri: value.uri }, ""),
        role: "link",
        tabindex: "0",
        "aria-label": value.displayText ?? value.label,
        "aria-disabled": "true",
      }),
      value.displayText ?? value.label,
    ];
  },
});

export const ComposerSkillNode = Node.create({
  name: "composerSkill",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    slug: { default: "", rendered: false },
    name: { default: "", rendered: false },
    description: { default: "", rendered: false },
  }),
  parseHTML: () => [
    {
      tag: "span[data-composer-skill]",
      getAttrs: (element) =>
        parseClipboardSkill(
          element instanceof HTMLElement ? element.getAttribute("data-composer-skill") : null,
        ) ?? false,
    },
  ],
  renderText: ({ node }) => `/${(node.attrs as ComposerSkillAttrs).slug}`,
  renderHTML: ({ node, HTMLAttributes }) => {
    const value = node.attrs as ComposerSkillAttrs;
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-composer-skill": JSON.stringify({
          slug: value.slug,
          name: value.name,
          description: value.description,
        }),
      }),
      `/${value.slug}`,
    ];
  },
});

function chipState(upload: ComposerPendingUploadAttrs): UploadState {
  return (
    uploads.read(upload.intakeId) ?? {
      kind: "failed",
      message: t`The upload was stopped.`,
      retryable: false,
    }
  );
}

const retryable = (state: UploadState) => state.kind === "failed" && state.retryable;

function chipAttributes(upload: ComposerPendingUploadAttrs, state: UploadState) {
  const button = retryable(state);
  return {
    "data-composer-upload": state.kind === "failed" && !button ? "refused" : state.kind,
    "data-intake-id": upload.intakeId,
    "data-name": upload.name,
    type: button ? "button" : undefined,
    role: button ? undefined : "status",
    contenteditable: "false",
    "aria-label":
      state.kind === "uploading"
        ? t`Uploading ${upload.name}`
        : button
          ? t`Failed upload: ${upload.name}`
          : undefined,
  };
}

function chipText(upload: ComposerPendingUploadAttrs, state: UploadState): string {
  if (state.kind !== "failed") return `${upload.name}…`;
  const message = state.message.replace(/[.。]$/, "");
  return state.retryable
    ? t`${upload.name}: ${message}. Click to retry, or remove it to send.`
    : t`${upload.name}: ${message}. Remove it to send.`;
}

export const ComposerUploadNode = Node.create({
  name: "composerUpload",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({ upload: { default: null } }),
  parseHTML: () => [
    {
      tag: "[data-composer-upload]",
      getAttrs: (element) => {
        const intakeId = element.getAttribute("data-intake-id");
        return intakeId
          ? { upload: { intakeId, name: element.getAttribute("data-name") ?? "" } }
          : false;
      },
    },
  ],
  renderHTML: ({ node, HTMLAttributes }) => {
    const upload = node.attrs.upload as ComposerPendingUploadAttrs;
    const state = chipState(upload);
    return [
      retryable(state) ? "button" : "span",
      mergeAttributes(HTMLAttributes, chipAttributes(upload, state)),
      chipText(upload, state),
    ];
  },
  addNodeView: () => (props) => {
    const upload = props.node.attrs.upload as ComposerPendingUploadAttrs;
    const frame = document.createElement("span");
    frame.contentEditable = "false";
    let chip: HTMLElement | null = null;
    const draw = () => {
      const state = chipState(upload);
      const tag = retryable(state) ? "BUTTON" : "SPAN";
      if (chip?.tagName !== tag) {
        const next = document.createElement(tag.toLowerCase());
        if (chip) chip.replaceWith(next);
        else frame.append(next);
        chip = next;
      }
      for (const [name, value] of Object.entries(chipAttributes(upload, state))) {
        if (value === undefined) chip.removeAttribute(name);
        else chip.setAttribute(name, value);
      }
      chip.textContent = chipText(upload, state);
    };
    draw();
    const unsubscribe = uploads.subscribe((changed) => {
      if (changed.has(upload.intakeId)) draw();
    });
    return {
      dom: frame,
      update: (node) =>
        node.type === props.node.type &&
        (node.attrs.upload as ComposerPendingUploadAttrs).intakeId === upload.intakeId,
      ignoreMutation: () => true,
      destroy: unsubscribe,
    };
  },
});

export function composerReferenceContent(reference: ComposerReferenceAttrs): JSONContent {
  return { type: "composerReference", attrs: { reference } };
}

export function composerSkillContent(skill: ComposerSkillAttrs): JSONContent {
  return { type: "composerSkill", attrs: skill };
}

export function composerSelection(selection: Selection): ComposerSelection {
  return { anchor: selection.anchor, head: selection.head };
}

export function restoreComposerSelection(editor: Editor, selection: ComposerSelection): void {
  editor.view.dispatch(
    editor.state.tr.setSelection(
      TextSelection.create(editor.state.doc, selection.anchor, selection.head),
    ),
  );
}

function collectOwnedUploads(doc: JSONContent): ComposerOwnedUpload[] {
  const ownedUploads: ComposerOwnedUpload[] = [];
  const seenIntakes = new Set<string>();
  const walk = (node: JSONContent) => {
    if (node.type === "composerReference") {
      const attrs = node.attrs?.reference as ComposerReferenceAttrs | undefined;
      const upload = attrs?.kind === "document" ? attrs.upload : null;
      if (upload && !seenIntakes.has(upload.intakeId)) {
        seenIntakes.add(upload.intakeId);
        ownedUploads.push(upload);
      }
      return;
    }
    node.content?.forEach(walk);
  };
  walk(doc);
  return ownedUploads;
}

export function composerDocHasContent(node: JSONContent): boolean {
  if (node.type === "text") return Boolean(node.text && node.text.trim().length > 0);
  if (node.type === "composerReference" || node.type === "horizontalRule") return true;
  if (node.type === "composerSkill") {
    return typeof node.attrs?.slug === "string" && node.attrs.slug.length > 0;
  }
  if (node.type === "codeBlock") {
    return (node.content ?? []).some((child) => Boolean(child.text && child.text.length > 0));
  }
  return (node.content ?? []).some(composerDocHasContent);
}

export function snapshotComposerDraft(
  doc: JSONContent,
  revision = 0,
  selection: ComposerSelection = { anchor: 1, head: 1 },
): ComposerDraftSnapshot {
  return { revision, doc, selection, ownedUploads: collectOwnedUploads(doc) };
}

export function serializeComposerText(doc: JSONContent): string {
  return serializeMessageDoc(doc).text;
}

export function serializeComposerDraft(
  doc: JSONContent,
  revision = 0,
  selection: ComposerSelection = { anchor: 1, head: 1 },
): ComposerSubmitEnvelope {
  const ownedUploads: ComposerOwnedUpload[] = [];
  const seenIntakes = new Set<string>();
  const message = serializeMessageDoc(doc, {
    onReference(reference) {
      const attrs = reference as ComposerReferenceAttrs;
      const upload = attrs.kind === "document" ? attrs.upload : null;
      if (upload && !seenIntakes.has(upload.intakeId)) {
        seenIntakes.add(upload.intakeId);
        ownedUploads.push(upload);
      }
    },
  });
  const draft = { revision, doc, selection, ownedUploads } as const;
  return {
    submissionId: crypto.randomUUID(),
    acceptedRevision: revision,
    ...message,
    draft,
  };
}

export function plainComposerDoc(text: string): JSONContent {
  const lines = text.split("\n");
  return {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: lines.flatMap((line, index) => [
          ...(index ? [{ type: "hardBreak" }] : []),
          ...(line ? [{ type: "text", text: line }] : []),
        ]),
      },
    ],
  };
}

let restorableDraftSchema: ReturnType<typeof getSchema> | null = null;
function restorableSchema(): ReturnType<typeof getSchema> {
  restorableDraftSchema ??= getSchema([
    StarterKit,
    ComposerReferenceNode,
    ComposerSkillNode,
    ComposerUploadNode,
  ]);
  return restorableDraftSchema;
}

export function composerDocEnd(doc: JSONContent): number {
  return Math.max(1, restorableSchema().nodeFromJSON(doc).content.size - 1);
}

export function parseRestorableComposerDraft(value: unknown): ComposerDraftSnapshot | null {
  try {
    if (!value || typeof value !== "object") return null;
    const snapshot = value as ComposerDraftSnapshot;
    if (
      !Number.isSafeInteger(snapshot.revision) ||
      snapshot.revision < 0 ||
      !Array.isArray(snapshot.ownedUploads) ||
      snapshot.doc?.type !== "doc"
    )
      return null;
    const clean = (node: JSONContent): JSONContent | null => {
      if (!node || typeof node !== "object" || typeof node.type !== "string")
        throw new Error("Invalid node");

      if (node.type === "composerReference") {
        const reference = parseClipboardReference(JSON.stringify(node.attrs?.reference));
        if (!reference) throw new Error("Invalid reference");
        if (reference.kind === "folder") return composerReferenceContent(reference);
        const upload = node.attrs?.reference?.upload as ComposerOwnedUpload | null;
        if (
          upload &&
          (typeof upload.intakeId !== "string" ||
            upload.documentId !== reference.documentId ||
            upload.uri !== reference.uri)
        )
          throw new Error("Invalid upload");
        return composerReferenceContent({
          ...reference,
          upload: upload && {
            intakeId: upload.intakeId,
            documentId: upload.documentId,
            uri: upload.uri,
          },
        });
      }
      if (node.type === "composerSkill" && !parseClipboardSkill(JSON.stringify(node.attrs)))
        throw new Error("Invalid skill");
      return {
        ...node,
        ...(node.content
          ? {
              content: node.content
                .map(clean)
                .filter((child): child is JSONContent => child !== null),
            }
          : {}),
      };
    };
    const doc = clean(snapshot.doc);
    if (!doc) return null;
    const parsed = restorableSchema().nodeFromJSON(doc);
    parsed.check();
    const saved = snapshot.selection;
    const valid =
      saved &&
      [saved.anchor, saved.head].every(
        (position) =>
          Number.isSafeInteger(position) &&
          position >= 0 &&
          position <= parsed.content.size &&
          parsed.resolve(position).parent.inlineContent,
      );
    const selection = valid
      ? TextSelection.create(parsed, saved.anchor, saved.head)
      : PMSelection.atStart(parsed);
    const transform = new Transform(parsed);
    const uploads: { position: number; size: number }[] = [];
    parsed.descendants((node, position) => {
      if (node.type.name === "composerUpload") uploads.push({ position, size: node.nodeSize });
    });
    for (const { position, size } of uploads.reverse()) transform.delete(position, position + size);
    const mapped = selection.map(transform.doc, transform.mapping);
    return snapshotComposerDraft(
      transform.doc.toJSON(),
      snapshot.revision,
      composerSelection(mapped),
    );
  } catch {
    return null;
  }
}
