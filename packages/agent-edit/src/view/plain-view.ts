import type { DocumentView, DocumentViewDescriptions } from "./document-view.js";
import {
  collapseNumericRanges,
  numberedOutlineSections,
  numberedView,
  resolveNumberedScope,
  stripNumberPrefixes,
} from "./numbered-view.js";

export const plainDescriptions: DocumentViewDescriptions = {
  read: "Read a document or section as plain Markdown. For paging or jumping to a grep hit, in accepts 1-based paragraph numbers or [start, end] ranges, and around centers on a paragraph number.",
  edit: 'Quote oldText with enough surrounding context to be unique, and replace it with newText (or "" to remove). Batch edits to one document. Use position to insert beside oldText or a paragraph number; use path#heading-slug to replace a whole section.',
  readPath: "Document path, e.g. `manuscript/Chapter 1`. Append `#heading-slug` for one section.",
  editPath: "Document path; append #heading-slug for one section.",
  readIn:
    "1-based paragraph number or inclusive [start, end] range for paging. Not with `around` or a `#fragment`.",
  readAround: "1-based paragraph number (e.g. from grep) to center the read on.",
  readFormat:
    "outline: headings. edits: your edit handles, newest first. changes: draft changes as CriticMarkup. edits and changes do not take in, around or version.",
  editIn:
    "Optional 1-based paragraph number or [start, end] range to narrow oldText or anchor position.",
  editAround: "Optional 1-based paragraph number to look near. Needs oldText.",
  oldText:
    "Quote the text to replace or remove (include surrounding text if it appears more than once). Omit for block inserts or a whole section named in path.",
  copyPath: "Source document path; append #heading-slug for a section.",
  copyIn: "1-based paragraph number or inclusive [start, end] range.",
  copyFrom:
    "Copy paragraphs with position instead of supplying newText. Select source paragraphs with from.in or from.path#heading-slug.",
  grepOutputMode:
    "content (default): matching passages with paragraph numbers for read(around). files_with_matches: file paths only. count: file paths with match counts.",
  pagingExamples: [
    '{"path":"manuscript/Chapter 2","around":"14"}',
    '{"path":"manuscript/Chapter 3","in":[40,95]}',
  ],
};

export const plainView: DocumentView = {
  ...numberedView,
  name: "plain",
  descriptions: plainDescriptions,
  resolve: resolveNumberedScope,
  cleanQuoted: stripNumberPrefixes,
  labelList: collapseNumericRanges,
  outlineSections: numberedOutlineSections,
  blockLine(label, body, outline) {
    if (outline) return `${body}  #${outline.section ?? label}`;
    // In plain mode, read shows raw Markdown without per-block prefixes.
    return body;
  },
  changeLine(_label, was, now, moved) {
    const line = numberedView.changeLine("", was, now, moved);
    return line.replace(/^:\s*/, "");
  },
};
