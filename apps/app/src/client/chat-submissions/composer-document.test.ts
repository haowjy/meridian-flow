import { describe, expect, it } from "vitest";

import {
  composerReferenceContent,
  hasUploadReferences,
  parseRestorableComposerDraft,
  plainComposerDoc,
  serializeComposerDraft,
} from "./composer-document";

const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, "0")}`;

describe("restorable draft selection", () => {
  it("keeps prose and chooses a safe caret for a corrupt stored selection", () => {
    const restored = parseRestorableComposerDraft(
      serializeComposerDraft(plainComposerDoc("hi"), 1, { anchor: 9999, head: 9999 }).draft,
    );
    expect(restored?.doc).toEqual(plainComposerDoc("hi"));
    expect(restored?.selection).toEqual({ anchor: 1, head: 1 });
  });
});

it("detects owned uploads from the document without changing the submitted message", () => {
  const docId = uuid(10);
  const uri = ".meridian/uploads/notes.md";
  const reference = {
    kind: "document" as const,
    documentId: docId,
    uri,
    label: "notes",
  };
  const doc = plainComposerDoc("Compare ");
  doc.content?.[0]?.content?.push(
    ...[reference, reference].map((value) => composerReferenceContent(value)),
  );
  const message = serializeComposerDraft(doc, 7, { anchor: 2, head: 2 });
  expect(message.draft).toEqual({
    doc,
    revision: 7,
    selection: { anchor: 2, head: 2 },
  });
  expect(hasUploadReferences(doc)).toBe(true);
  expect(hasUploadReferences(plainComposerDoc("plain"))).toBe(false);
  expect(message.text).toBe(
    "Compare [notes](/.meridian/uploads/notes.md)[notes](/.meridian/uploads/notes.md)",
  );
  expect(message.references).toEqual([
    {
      kind: "document",
      documentId: docId,
      uri,
    },
  ]);
});
