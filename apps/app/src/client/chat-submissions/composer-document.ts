import { classifyLinkTarget, isInternalLinkTarget, parseLinkRef } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type {
  SubmittedReference,
  UploadIntakeResult,
  UserMessageBlock,
} from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import {
  type MessageSkill,
  parseReferenceNodeAttrs,
  type ReferenceNodeInput,
  referenceNode,
  serializeMessageDoc,
} from "@meridian/thread-client";
import type { Editor, JSONContent } from "@tiptap/core";
import { getSchema, mergeAttributes, Node } from "@tiptap/core";
import type { Selection } from "@tiptap/pm/state";
import { Selection as PMSelection, TextSelection } from "@tiptap/pm/state";
import type { AuthoritativeReference, ReferenceTerminalRow } from "@/core/completion";
import { createComposerEditorExtensions } from "@/core/editor/config";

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

export type ComposerSkillAttrs = MessageSkill;

/** A row the picker chose; one matched through an alias keeps the alias as the chip's text. */
export function pickedRowReference(row: ReferenceTerminalRow): ReferenceNodeInput {
  const reference = pickedReference(row.action.reference);
  return row.kind === "file" && row.alias ? { ...reference, label: row.alias } : reference;
}

export function pickedReference(reference: AuthoritativeReference): ReferenceNodeInput {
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

export function composerReferenceContent(reference: ReferenceNodeInput): JSONContent {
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

function isUploadUri(uri: string): boolean {
  return parseToolAddress(uri)?.mount.kind === "uploads";
}

function collectOwnedUploads(doc: JSONContent): ComposerOwnedUpload[] {
  const ownedUploads: ComposerOwnedUpload[] = [];
  const seenIntakes = new Set<string>();
  const walk = (node: JSONContent) => {
    if (node.type === "reference") {
      const ref = parseReferenceNodeAttrs(node.attrs);
      if (ref?.kind === "document" && isUploadUri(ref.uri) && !seenIntakes.has(ref.documentId)) {
        seenIntakes.add(ref.documentId);
        ownedUploads.push({
          intakeId: ref.documentId,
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
  if (node.type === "reference" || node.type === "horizontal_rule") return true;
  if (node.type === "composerSkill") {
    return typeof node.attrs?.slug === "string" && node.attrs.slug.length > 0;
  }
  if (node.type === "code_block") {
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
      if (
        reference.kind === "document" &&
        isUploadUri(reference.uri) &&
        !seenIntakes.has(reference.documentId)
      ) {
        seenIntakes.add(reference.documentId);
        ownedUploads.push({
          intakeId: reference.documentId,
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
  return restorableSchema()
    .nodeFromJSON({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: lines.flatMap((line, index) => [
            ...(index ? [{ type: "hard_break" }] : []),
            ...(line ? [{ type: "text", text: line }] : []),
          ]),
        },
      ],
    })
    .toJSON();
}

let restorableDraftSchema: ReturnType<typeof getSchema> | null = null;
function restorableSchema(): ReturnType<typeof getSchema> {
  restorableDraftSchema ??= getSchema(
    createComposerEditorExtensions({
      extraExtensions: [ComposerSkillNode],
    }),
  );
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
  });
}

function validateReferenceNode(attrs: Record<string, unknown> | undefined): JSONContent | null {
  if (!attrs) return null;
  const href = typeof attrs.href === "string" ? attrs.href : "";
  const target = href ? classifyLinkTarget(href) : null;
  if (!target || !isInternalLinkTarget(target)) return null;
  const parsedRef = parseLinkRef(attrs.ref);
  if (parsedRef?.kind !== "doc" && parsedRef?.kind !== "folder") return null;
  if (typeof attrs.label !== "string") return null;
  return {
    type: "reference",
    attrs: {
      href,
      ref: attrs.ref,
      title: typeof attrs.title === "string" ? attrs.title : null,
      label: attrs.label,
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
    return snapshotComposerDraft(parsed.toJSON(), snapshot.revision, composerSelection(selection));
  } catch {
    return null;
  }
}
