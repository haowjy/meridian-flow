import {
  classifyLinkTarget,
  type DocumentRef,
  type FolderRef,
  isInternalLinkTarget,
  normalizeLinkHref,
  parseLinkRef,
} from "@meridian/contracts";
import { formatMarkdownLink } from "@meridian/markup/links";
import { type Editor, getMarkRange } from "@tiptap/core";
import type { Mark, Node as ProseMirrorNode } from "@tiptap/pm/model";
import { type EditorState, NodeSelection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { Mappable } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import {
  anchorRange,
  type EditorAnchor,
  followAnchor,
  resolveAnchor,
  resolveAnchorIn,
} from "../anchors";
import { endUndoStep } from "../editor-history";
import { assignWrittenHref } from "./link-assignment";
import { linkKeyOfAttrs } from "./link-resolution";
import { getLinkAnswerCache } from "./link-storage";

export type LinkIdentity = Mark | ProseMirrorNode;

export function isReferenceNode(identity: LinkIdentity): identity is ProseMirrorNode {
  return "nodeSize" in identity;
}

export function sameLinkIdentity(a: LinkIdentity, b: LinkIdentity): boolean {
  if (isReferenceNode(a) !== isReferenceNode(b)) return false;
  return isReferenceNode(a) ? a.eq(b as ProseMirrorNode) : a.eq(b as Mark);
}

export function linkText(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): { text: string; at(offset: number, side: -1 | 1): number } {
  const runs: Array<{
    offset: number;
    textLength: number;
    pos: number;
    pmLength: number;
    atom: boolean;
  }> = [];
  let text = "";
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "reference") {
      const label = String(node.attrs.label ?? "");
      runs.push({
        offset: text.length,
        textLength: label.length,
        pos,
        pmLength: node.nodeSize,
        atom: true,
      });
      text += label;
      return false;
    }
    if (!node.isText) return;
    const start = Math.max(from, pos);
    const end = Math.min(to, pos + node.nodeSize);
    const length = end - start;
    runs.push({
      offset: text.length,
      textLength: length,
      pos: start,
      pmLength: length,
      atom: false,
    });
    text += (node.text ?? "").slice(start - pos, end - pos);
  });
  const at = (offset: number, side: -1 | 1) => {
    const run =
      (side < 0
        ? runs.find((r) => offset > r.offset && offset <= r.offset + r.textLength)
        : runs.find((r) => offset >= r.offset && offset < r.offset + r.textLength)) ??
      (side < 0 ? runs[0] : runs.at(-1));
    if (!run) return from;
    if (!run.atom) return run.pos + Math.max(0, Math.min(run.pmLength, offset - run.offset));
    if (offset <= run.offset) return run.pos;
    if (offset >= run.offset + run.textLength) return run.pos + run.pmLength;
    return side > 0 ? run.pos : run.pos + run.pmLength;
  };
  return { text, at };
}

export type LinkSelection = {
  from: number;
  to: number;
  attributes: Record<string, unknown>;
  /**
   * The mark or reference node itself. Both support `.eq`, so the same link
   * resolved before and after an edit above it still matches.
   */
  identity: LinkIdentity;
};

function referenceAt(doc: ProseMirrorNode, pos: number): LinkSelection | null {
  if (pos < 0 || pos > doc.content.size) return null;
  const node = doc.resolve(pos).nodeAfter;
  if (node?.type.name !== "reference") return null;
  return { from: pos, to: pos + node.nodeSize, attributes: node.attrs, identity: node };
}

function externalLinkAt(state: EditorState, pos: number): LinkSelection | null {
  const linkType = state.schema.marks.link;
  if (!linkType || pos < 0 || pos > state.doc.content.size) return null;
  const range = getMarkRange(state.doc.resolve(pos), linkType);
  if (!range) return null;

  const mark = state.doc
    .resolve(range.from)
    .nodeAfter?.marks.find((candidate) => candidate.type === linkType);
  return mark ? { from: range.from, to: range.to, attributes: mark.attrs, identity: mark } : null;
}

export function linkAtSelection(editor: Editor): LinkSelection | null {
  const { state } = editor;
  const { selection } = state;
  if (selection instanceof NodeSelection) {
    return referenceAt(state.doc, selection.from);
  }
  if (!selection.empty) {
    if (selection.to === selection.from + 1) {
      const ref = referenceAt(state.doc, selection.from);
      if (ref) return ref;
    }
    if (!editor.isActive("link")) return null;
    return externalLinkAt(state, selection.from);
  }
  return externalLinkAt(state, selection.from);
}

export function linkAt(state: EditorState, pos: number): LinkSelection | null {
  // Callers arrive with positions a stored cursor resolved to, which can sit
  // at the very end of the document, and with the character after them.
  // Resolving off the end throws inside the binding's update handler, and the
  // editor stops applying peer writes.
  if (pos < 0 || pos > state.doc.content.size) return null;
  return referenceAt(state.doc, pos) ?? externalLinkAt(state, pos);
}

export function linkAtElement(view: EditorView, anchor: HTMLElement): LinkSelection | null {
  const pos = view.posAtDOM(anchor, 0);
  const ref = referenceAt(view.state.doc, pos);
  if (ref) return ref;
  return externalLinkAt(view.state, pos + 1) ?? externalLinkAt(view.state, pos);
}

function linkAtRange(
  state: EditorState,
  range: { from: number; to: number },
  expected: LinkIdentity,
): LinkSelection | null {
  if (isReferenceNode(expected)) {
    return referenceAt(state.doc, range.from);
  }
  return externalLinkAt(state, range.from + 1) ?? externalLinkAt(state, range.from);
}

export function linkAttributesAtSelection(editor: Editor): Record<string, unknown> | null {
  return linkAtSelection(editor)?.attributes ?? null;
}

export type LinkAnchor = EditorAnchor;

export const anchorLinkRange = anchorRange;

export const resolveLinkAnchor = resolveAnchor;

export type LinkDraft = LinkAnchor & {
  existing: boolean;
  identity: LinkIdentity | null;
  needsText: boolean;
  text: string;
  href: string;
};

export type LinkCommit = {
  text: string;
  href: string;
  ref?: DocumentRef | FolderRef;
  imageCapable?: boolean;
};

export type LinkCommitResult = "applied" | "removed" | "invalid" | "refused";

export function resolveLinkDraft(editor: Editor): LinkDraft {
  const { empty, from, to } = editor.state.selection;
  const link = linkAtSelection(editor);
  if (!link) {
    return {
      ...anchorLinkRange(editor.state, { from, to }),
      existing: false,
      identity: null,
      needsText: empty,
      text: linkText(editor.state.doc, from, to).text,
      href: "",
    };
  }

  return {
    ...anchorLinkRange(editor.state, { from: link.from, to: link.to }),
    existing: true,
    identity: link.identity,
    needsText: false,
    text: linkText(editor.state.doc, link.from, link.to).text,
    href: linkKeyOfAttrs(link.attributes).href,
  };
}

export function mapLinkDraft(
  state: EditorState,
  draft: LinkDraft,
  mapping: Mappable,
): LinkDraft | null {
  const at = followAnchor(state, draft, mapping);
  if (!at || (draft.existing && at.from === at.to)) return null;
  if (draft.identity) {
    const current = linkAtRange(state, at, draft.identity);
    if (!current || !sameLinkIdentity(current.identity, draft.identity)) return null;
  }
  return { ...draft, ...at };
}

export function relocateLink(
  state: EditorState,
  link: { anchor: LinkAnchor; identity: LinkIdentity },
  mapping: Mappable,
): LinkSelection | null {
  const at = resolveLinkAnchor(state, link.anchor, mapping);
  if (!at) return null;

  const current = linkAtRange(state, at, link.identity);
  return current && sameLinkIdentity(current.identity, link.identity) ? current : null;
}

function sharedInlineMarks(state: EditorState, from: number, to: number): readonly Mark[] {
  let marks: readonly Mark[] | undefined;
  state.doc.nodesBetween(from, to, (node) => {
    if (!node.isInline) return;
    marks = marks ? marks.filter((mark) => mark.isInSet(node.marks)) : node.marks;
  });
  return marks ?? state.storedMarks ?? state.doc.resolve(from).marks();
}

function addExternalLinkMark(tr: Transaction, from: number, to: number, linkMark: Mark): void {
  tr.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "reference") return false;
    if (!node.isText) return;
    const start = Math.max(from, pos);
    const end = Math.min(to, pos + node.nodeSize);
    if (end > start) tr.addMark(start, end, linkMark);
  });
}

export function insertTrailingSpaceIfNeeded(
  tr: Transaction,
  pos: number,
  plainMarks: readonly Mark[],
): void {
  const $after = tr.doc.resolve(pos);
  const nextChar = $after.nodeAfter?.isText ? ($after.nodeAfter.text?.[0] ?? "") : "";
  if (!nextChar || !/[\s.,;:!?)\]}>]/.test(nextChar)) {
    tr.insert(pos, tr.doc.type.schema.text(" ", plainMarks));
    tr.setSelection(TextSelection.create(tr.doc, pos + 1));
  } else {
    tr.setSelection(TextSelection.create(tr.doc, pos));
  }
}

function unlinkReference(editor: Editor, from: number, to: number): boolean {
  const ref = referenceAt(editor.state.doc, from);
  if (!ref || ref.to !== to || !isReferenceNode(ref.identity)) return false;
  const { state } = editor;
  const linkType = state.schema.marks.link;
  const label = String(ref.identity.attrs.label ?? "");
  const marks = ref.identity.marks.filter((mark) => mark.type !== linkType);
  const tr = state.tr;
  if (label) {
    tr.replaceWith(from, to, state.schema.text(label, marks));
    tr.setSelection(TextSelection.create(tr.doc, from, from + label.length));
  } else {
    tr.delete(from, to);
  }
  editor.view.dispatch(tr);
  editor.commands.focus();
  return true;
}

export function commitLinkDraft(
  editor: Editor,
  draft: LinkDraft,
  commit: LinkCommit,
): LinkCommitResult {
  if (editor.isDestroyed || !editor.isEditable) return "refused";

  const range = resolveAnchorIn(editor.state, draft);
  if (!range || (draft.existing && range.from === range.to)) return "refused";
  if (draft.identity) {
    const current = linkAtRange(editor.state, range, draft.identity);
    if (!current || !sameLinkIdentity(current.identity, draft.identity)) return "refused";
  }

  const href = commit.href.trim();
  if (!href) {
    if (!draft.existing) return "invalid";
    const removed = runLinkEdit(editor, () => {
      if (draft.identity && isReferenceNode(draft.identity)) {
        return unlinkReference(editor, range.from, range.to);
      }
      return editor.chain().focus().setTextSelection(range).unsetLink().run();
    });
    return removed ? "removed" : "refused";
  }

  const normalized = normalizeLinkHref(href);
  if (!normalized) return "invalid";
  const target = classifyLinkTarget(normalized);
  if (!target) return "invalid";
  const attrs = committedLinkAttrs(editor, draft, normalized, commit.ref);

  if (isInternalLinkTarget(target)) {
    const label = commit.text.trim() || draft.text || normalized;
    const applied = runLinkEdit(editor, () => {
      const { state } = editor;
      const refType = state.schema.nodes.reference;
      if (!refType) return false;
      const composerSchema = Boolean(refType.spec.attrs && "uploadIntakeId" in refType.spec.attrs);
      const parsedRef = parseLinkRef(attrs.ref);
      const hasResolvedRef = parsedRef?.kind === "doc" || parsedRef?.kind === "folder";
      const linkType = state.schema.marks.link;
      const tr = state.tr;
      if (composerSchema && !hasResolvedRef) {
        const plain = formatMarkdownLink(label, attrs.href);
        const marks = sharedInlineMarks(state, range.from, range.to).filter(
          (mark) => mark.type !== linkType,
        );
        tr.replaceWith(range.from, range.to, state.schema.text(plain, marks));
        tr.setSelection(TextSelection.create(tr.doc, range.from + plain.length));
        editor.view.dispatch(tr);
        editor.commands.focus();
        return true;
      }
      if (draft.existing && draft.identity && isReferenceNode(draft.identity)) {
        const sameTarget =
          attrs.ref === draft.identity.attrs.ref && attrs.href === draft.identity.attrs.href;
        const composerAttrs = composerSchema
          ? {
              uploadIntakeId: sameTarget ? draft.identity.attrs.uploadIntakeId : null,
              imageCapable: sameTarget
                ? Boolean(draft.identity.attrs.imageCapable)
                : Boolean(commit.imageCapable),
            }
          : {};
        tr.setNodeMarkup(range.from, undefined, { ...attrs, ...composerAttrs, label });
      } else {
        const marks = sharedInlineMarks(state, range.from, range.to).filter(
          (mark) => mark.type !== linkType,
        );
        const composerAttrs = composerSchema
          ? { imageCapable: Boolean(commit.imageCapable), uploadIntakeId: null }
          : {};
        const node = refType.create({ ...attrs, ...composerAttrs, label }, null, marks);
        tr.replaceWith(range.from, range.to, node);
        const afterPos = range.from + node.nodeSize;
        if (draft.needsText) {
          insertTrailingSpaceIfNeeded(tr, afterPos, marks);
        } else {
          tr.setSelection(TextSelection.create(tr.doc, afterPos));
        }
      }
      editor.view.dispatch(tr);
      editor.commands.focus();
      return true;
    });
    return applied ? "applied" : "refused";
  }

  // External link target
  if (draft.existing && draft.identity && isReferenceNode(draft.identity)) {
    const text = commit.text.trim() || draft.text || normalized;
    const applied = runLinkEdit(editor, () => {
      const { state } = editor;
      const linkType = state.schema.marks.link;
      if (!linkType) return false;
      const refNode = draft.identity as ProseMirrorNode;
      const marks = linkType
        .create(attrs)
        .addToSet(refNode.marks.filter((mark) => mark.type !== linkType));
      const tr = state.tr.replaceWith(range.from, range.to, state.schema.text(text, marks));
      tr.setSelection(TextSelection.create(tr.doc, range.from + text.length));
      editor.view.dispatch(tr);
      editor.commands.focus();
      return true;
    });
    return applied ? "applied" : "refused";
  }

  if (!draft.needsText && (!commit.text.trim() || commit.text === draft.text)) {
    const applied = runLinkEdit(editor, () => {
      const { state } = editor;
      const linkType = state.schema.marks.link;
      if (!linkType) return false;
      const tr = state.tr;
      addExternalLinkMark(tr, range.from, range.to, linkType.create(attrs));
      // Only pills were selected: nothing to link, and a paste falls through to the editor.
      if (!tr.docChanged) return false;
      tr.setSelection(TextSelection.create(tr.doc, range.from, range.to));
      editor.view.dispatch(tr);
      editor.commands.focus();
      return true;
    });
    return applied ? "applied" : "refused";
  }

  const text = commit.text.trim() || normalized;
  const applied = runLinkEdit(editor, () => {
    const { state } = editor;
    const linkType = state.schema.marks.link;
    if (!linkType) return false;
    const shown = linkText(state.doc, range.from, range.to);
    const before = Array.from(shown.text);
    const after = Array.from(text);
    let prefix = 0;
    let suffix = 0;
    while (prefix < Math.min(before.length, after.length) && before[prefix] === after[prefix])
      prefix += 1;
    while (
      suffix < Math.min(before.length, after.length) - prefix &&
      before[before.length - suffix - 1] === after[after.length - suffix - 1]
    )
      suffix += 1;
    const from = shown.at(before.slice(0, prefix).join("").length, 1);
    const to = shown.at(before.slice(0, before.length - suffix).join("").length, -1);
    const inserted = after.slice(prefix, after.length - suffix).join("");
    const marks = sharedInlineMarks(state, from, to);
    const tr = state.tr;
    if (inserted) tr.replaceWith(from, to, state.schema.text(inserted, marks));
    else tr.delete(from, to);
    const mappedTo = tr.mapping.map(range.to);
    addExternalLinkMark(tr, range.from, mappedTo, linkType.create(attrs));
    if (draft.needsText) {
      const plainMarks = marks.filter((mark) => mark.type !== linkType);
      insertTrailingSpaceIfNeeded(tr, mappedTo, plainMarks);
    }
    editor.view.dispatch(tr);
    editor.commands.focus();
    return true;
  });
  return applied ? "applied" : "refused";
}

function committedLinkAttrs(
  editor: Editor,
  draft: LinkDraft,
  href: string,
  picked: DocumentRef | FolderRef | undefined,
): { href: string; title: string | null; ref: string | null } {
  if (!picked && draft.existing && draft.identity && href === draft.href) {
    const { attrs } = draft.identity;
    const stored = linkKeyOfAttrs(attrs);
    return {
      href: stored.href || href,
      title: typeof attrs.title === "string" ? attrs.title : null,
      ref: stored.ref,
    };
  }
  if (picked) return { href, title: null, ref: picked };
  const scope = getLinkAnswerCache(editor)?.assignment;
  return {
    ...assignWrittenHref(href, scope?.holderUri ?? null, scope?.index ?? null),
    title: null,
  };
}

export function selectionCoversLink(
  state: EditorState,
  range: { from: number; to: number },
): boolean {
  const { selection } = state;
  return !selection.empty && selection.from <= range.from && selection.to >= range.to;
}

export function removeLinkAt(editor: Editor, range: { from: number; to: number }): boolean {
  if (editor.isDestroyed || !editor.isEditable) return false;
  return runLinkEdit(editor, () => {
    const ref = referenceAt(editor.state.doc, range.from);
    if (ref && ref.to === range.to) {
      return unlinkReference(editor, range.from, range.to);
    }
    return editor.chain().focus().setTextSelection(range).unsetLink().run();
  });
}

function runLinkEdit(editor: Editor, apply: () => boolean): boolean {
  endUndoStep(editor.state);
  const applied = apply();
  endUndoStep(editor.state);
  return applied;
}
