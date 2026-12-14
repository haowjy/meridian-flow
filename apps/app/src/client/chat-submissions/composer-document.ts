import { classifyLinkTarget, isInternalLinkTarget, parseLinkRef } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { SubmittedReference, UserMessageBlock } from "@meridian/contracts/protocol";
import { documentMarks, documentNodes } from "@meridian/prosemirror-schema";
import {
  type MessageSkill,
  parseReferenceNodeAttrs,
  type ReferenceNodeInput,
  referenceNode,
  serializeMessageDoc,
} from "@meridian/thread-client";
import type { Editor, JSONContent } from "@tiptap/core";
import { mergeAttributes, Node } from "@tiptap/core";
import { type NodeSpec, Schema } from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import { Selection as PMSelection, TextSelection } from "@tiptap/pm/state";
import type { AuthoritativeReference, ReferenceTerminalRow } from "@/core/completion";

export type ComposerDraftRevision = number;
export type ComposerSelection = Readonly<{ anchor: number; head: number }>;
export type ComposerDraftSnapshot = Readonly<{
  revision: ComposerDraftRevision;
  doc: JSONContent;
  selection: ComposerSelection;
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

export function isUploadUri(uri: string): boolean {
  return parseToolAddress(uri)?.mount.kind === "uploads";
}

export function hasUploadReferences(doc: JSONContent): boolean {
  if (doc.type === "reference") {
    const ref = parseReferenceNodeAttrs(doc.attrs);
    return Boolean(ref?.kind === "document" && isUploadUri(ref.uri));
  }
  return (doc.content ?? []).some(hasUploadReferences);
}

export function referencedUploadIds(doc: JSONContent, ids = new Set<string>()): Set<string> {
  if (doc.type === "reference") {
    const ref = parseReferenceNodeAttrs(doc.attrs);
    if (ref?.kind === "document" && isUploadUri(ref.uri)) ids.add(ref.documentId);
    return ids;
  }
  for (const child of doc.content ?? []) referencedUploadIds(child, ids);
  return ids;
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
  return { revision, doc, selection };
}

export function serializeComposerText(doc: JSONContent): string {
  return serializeMessageDoc(doc).text;
}

export function serializeComposerDraft(
  doc: JSONContent,
  revision = 0,
  selection: ComposerSelection = { anchor: 1, head: 1 },
): ComposerSubmitEnvelope {
  const message = serializeMessageDoc(doc);
  const draft = { revision, doc, selection } as const;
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

function withoutBlockId(spec: NodeSpec): NodeSpec {
  if (!spec.attrs || !("id" in spec.attrs)) return spec;
  const { id: _id, ...attrs } = spec.attrs;
  return { ...spec, attrs };
}

let restorableDraftSchema: Schema | null = null;
function restorableSchema(): Schema {
  restorableDraftSchema ??= new Schema({
    nodes: {
      doc: { content: "block+" },
      paragraph: withoutBlockId(documentNodes.paragraph),
      text: documentNodes.text,
      hard_break: documentNodes.hard_break,
      horizontal_rule: withoutBlockId(documentNodes.horizontal_rule),
      code_block: withoutBlockId(documentNodes.code_block),
      reference: documentNodes.reference,
      composerSkill: {
        group: "inline pill",
        inline: true,
        atom: true,
        selectable: true,
        draggable: true,
        attrs: {
          slug: { default: "" },
          name: { default: "" },
          description: { default: "" },
        },
      },
    },
    marks: {
      strong: documentMarks.strong,
      em: documentMarks.em,
      code: documentMarks.code,
      link: documentMarks.link,
      strike: documentMarks.strike,
    },
  });
  return restorableDraftSchema;
}

export function composerDocEnd(doc: JSONContent): number {
  return Math.max(1, restorableSchema().nodeFromJSON(doc).content.size - 1);
}

export function canonicalComposerDoc(doc: JSONContent): JSONContent {
  return restorableSchema().nodeFromJSON(doc).toJSON();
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
      snapshot.doc?.type !== "doc"
    )
      return null;
    const clean = (node: JSONContent): JSONContent | null => {
      if (!node || typeof node !== "object" || typeof node.type !== "string")
        throw new Error("Invalid node");

      if (node.type === "reference") {
        const valid = validateReferenceNode(node.attrs);
        if (!valid) throw new Error("Invalid reference");
        return node.marks?.length ? { ...valid, marks: node.marks } : valid;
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
