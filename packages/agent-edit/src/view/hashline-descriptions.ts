import type { DocumentViewDescriptions } from "./document-view.js";

export const hashlineDescriptions: DocumentViewDescriptions = {
  read: "Read a document or section. Each paragraph has a block hash. For paging, in accepts 1-based block numbers.",
  edit: 'Quote oldText to replace it with newText or remove it with newText: "". Batch edits to one document. Use position to insert or copy; use path#heading-slug to replace a whole section. In draft mode changes go to the document\'s draft, including in `~/spaces/me/` and editable attachments. Account files under `~/.mars/` and `~/.meridian/`, and `.meridian/scratch/`, stay live.',
  readPath: "Document path, e.g. `manuscript/Chapter 1`. Append `#heading-slug` for one section. ",
  editPath: "Document path; append #heading-slug for one section.",
  readIn:
    "A string is a block hash (even if all digits); an integer is a 1-based block number. Or an inclusive [start, end] range of either. Not with `around` or a `#fragment`.",
  readAround: "Block hash to center the read on. Not with `in` or a `#fragment`.",
  readFormat:
    "outline: headings. edits: your edit handles, newest first. changes: draft changes as CriticMarkup. edits and changes do not take in, around or version.",
  editIn:
    "Block hash (quoted). Narrows the oldText search or anchors an insert with position. Use [firstHash, lastHash] to search a range.",
  editAround: "Block hash to look near. Needs oldText.",
  oldText:
    "Quote the text to replace or remove, across paragraphs if needed. Omit for block inserts or a whole section named in path.",
  copyPath: "Source document path; append #heading-slug for a section.",
  copyIn: "Block hash or inclusive [firstHash, lastHash]. Quote hashes, even when all digits.",
  copyFrom:
    "Copy blocks with position instead of supplying newText. Select source blocks with from.in or from.path#heading-slug.",
  grepOutputMode:
    "content (default): matching passages with block hashes. files_with_matches: file paths only. count: file paths with match counts.",
  pagingExamples: [
    '{"path":"manuscript/Chapter 2","in":"2194"}',
    '{"path":"manuscript/Chapter 3","in":[40,95]}',
  ],
};
