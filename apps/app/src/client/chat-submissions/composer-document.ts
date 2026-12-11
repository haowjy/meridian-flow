import { t } from "@lingui/core/macro";
import {
  classifyLinkTarget,
  isInternalLinkTarget,
  parseLinkRef,
  resolveDocumentHref,
} from "@meridian/contracts";
import type {
  SubmittedReference,
  UploadIntakeResult,
  UserMessageBlock,
} from "@meridian/contracts/protocol";
import { filetypeForPath } from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import {
  imageCapable,
  type MessageReference,
  type MessageSkill,
  messageReferenceFromNodeAttrs,
  referenceNode,
  serializeMessageDoc,
} from "@meridian/thread-client";
import type { Editor, JSONContent } from "@tiptap/core";
import { getSchema, mergeAttributes, Node } from "@tiptap/core";
import type { Selection } from "@tiptap/pm/state";
import { Selection as PMSelection, TextSelection } from "@tiptap/pm/state";
import { Transform } from "@tiptap/pm/transform";
import StarterKit from "@tiptap/starter-kit";
import type { AuthoritativeReference, ReferenceTerminalRow } from "@/core/completion";
import { MeridianReference } from "@/core/editor/extensions/meridian-extensions";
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

export type ComposerPendingUploadAttrs = { intakeId: string; name: string; mimeType?: string };
export type ComposerSkillAttrs = MessageSkill;

/** A row the picker chose; one matched through an alias keeps the alias as the chip's text. */
export function pickedRowAttrs(row: ReferenceTerminalRow): MessageReference {
  const attrs = pickedReferenceAttrs(
    row.action.reference,
    row.kind === "file" ? row.fileKind : null,
  );
  return row.kind === "file" && row.alias ? { ...attrs, displayText: row.alias } : attrs;
}

export function pickedReferenceAttrs(
  reference: AuthoritativeReference,
  fileKind: "document" | "asset" | null,
): MessageReference {
  if (reference.kind === "folder") {
    return {
      kind: "folder",
      folderId: reference.folderId,
      uri: reference.uri,
      label: reference.label,
    };
  }
  return {
    kind: "document",
    documentId: reference.documentId,
    uri: reference.uri,
    label: reference.label,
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

export const ComposerReferenceNode = MeridianReference.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      imageCapable: {
        default: false,
        rendered: false,
        parseHTML: (element: HTMLElement) => {
          const raw =
            element.getAttribute("data-meridian-link") ?? element.getAttribute("href") ?? "";
          const resolved = resolveDocumentHref(raw, null);
          return resolved?.kind === "document" && imageCapable(filetypeForPath(resolved.uri));
        },
      },
      uploadIntakeId: {
        default: null,
        rendered: false,
      },
    };
  },
});

export const ComposerSkillNode = Node.create({
  name: "composerSkill",
  group: "inline pill",
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,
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
  group: "inline pill",
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,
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
});

export function composerReferenceContent(reference: MessageReference): JSONContent {
  return referenceNode(reference);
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
    if (node.type === "reference") {
      const ref = messageReferenceFromNodeAttrs(node.attrs);
      const intakeId = ref?.kind === "document" ? ref.upload?.intakeId : null;
      if (ref?.kind === "document" && intakeId && !seenIntakes.has(intakeId)) {
        seenIntakes.add(intakeId);
        ownedUploads.push({
          intakeId,
          documentId: ref.documentId,
          uri: ref.uri as UploadIntakeResult["uri"],
        });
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
  if (node.type === "reference" || node.type === "horizontalRule") return true;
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
      const intakeId = reference.kind === "document" ? reference.upload?.intakeId : null;
      if (reference.kind === "document" && intakeId && !seenIntakes.has(intakeId)) {
        seenIntakes.add(intakeId);
        ownedUploads.push({
          intakeId,
          documentId: reference.documentId,
          uri: reference.uri as UploadIntakeResult["uri"],
        });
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

/** Migrates drafts saved in sessionStorage before `composerReference` merged into `reference`. */
function migrateLegacyComposerReference(raw: unknown): JSONContent | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  if (
    typeof value.uri !== "string" ||
    typeof value.label !== "string" ||
    (value.displayText !== undefined && typeof value.displayText !== "string")
  )
    return null;
  const label = (value.displayText as string | undefined) ?? value.label;
  if (value.kind === "folder") {
    const folderId = parseRequestId(value.folderId);
    if (!folderId || !value.uri) return null;
    return composerReferenceContent({
      kind: "folder",
      folderId,
      uri: value.uri,
      label,
    });
  }
  if (value.kind !== "document") return null;
  const documentId = parseRequestId(value.documentId);
  if (!documentId || !value.uri) return null;
  const upload = value.upload as ComposerOwnedUpload | null | undefined;
  if (
    upload &&
    (typeof upload.intakeId !== "string" ||
      upload.documentId !== documentId ||
      upload.uri !== value.uri)
  )
    return null;
  return composerReferenceContent({
    kind: "document",
    documentId,
    uri: value.uri,
    label,
    imageCapable: Boolean(value.imageCapable),
    upload: upload ? { intakeId: upload.intakeId } : null,
  });
}

function validateReferenceNode(attrs: Record<string, unknown> | undefined): JSONContent | null {
  if (!attrs) return null;
  const href = typeof attrs.href === "string" ? attrs.href : "";
  const target = href ? classifyLinkTarget(href) : null;
  if (!target || !isInternalLinkTarget(target)) return null;
  const parsedRef = attrs.ref == null ? null : parseLinkRef(attrs.ref);
  if (attrs.ref != null && !parsedRef) return null;
  if (typeof attrs.label !== "string") return null;
  const uploadIntakeId =
    typeof attrs.uploadIntakeId === "string" && attrs.uploadIntakeId ? attrs.uploadIntakeId : null;
  if (uploadIntakeId && parsedRef?.kind !== "doc") return null;
  return {
    type: "reference",
    attrs: {
      href,
      ref: attrs.ref ?? null,
      title: typeof attrs.title === "string" ? attrs.title : null,
      label: attrs.label,
      imageCapable: Boolean(attrs.imageCapable),
      uploadIntakeId,
    },
  };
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

      if (node.type === "reference") {
        const valid = validateReferenceNode(node.attrs);
        if (!valid) throw new Error("Invalid reference");
        return valid;
      }
      if (node.type === "composerReference") {
        const migrated = migrateLegacyComposerReference(node.attrs?.reference);
        if (!migrated) throw new Error("Invalid legacy reference");
        return migrated;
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
    const pendingUploads: { position: number; size: number }[] = [];
    parsed.descendants((node, position) => {
      if (node.type.name === "composerUpload")
        pendingUploads.push({ position, size: node.nodeSize });
    });
    for (const { position, size } of pendingUploads.reverse())
      transform.delete(position, position + size);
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
