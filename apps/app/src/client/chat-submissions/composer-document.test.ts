import { describe, expect, it } from "vitest";

import {
  composerReferenceContent,
  parseRestorableComposerDraft,
  plainComposerDoc,
  serializeComposerDraft,
} from "./composer-document";

const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, "0")}`;

describe("restorable draft selection", () => {
  it("maps an end caret through multiple pending uploads", () => {
    const doc = plainComposerDoc("hi");
    doc.content?.[0]?.content?.push(
      ...["a", "b"].map((intakeId) => ({
        type: "composerUpload",
        attrs: { upload: { intakeId, name: "file" } },
      })),
    );
    const restored = parseRestorableComposerDraft(
      serializeComposerDraft(doc, 1, { anchor: 5, head: 5 }).draft,
    );
    expect(restored?.doc).toEqual(plainComposerDoc("hi"));
    expect(restored?.selection).toEqual({ anchor: 3, head: 3 });
  });
  it("keeps prose and chooses a safe caret for a corrupt stored selection", () => {
    const restored = parseRestorableComposerDraft(
      serializeComposerDraft(plainComposerDoc("hi"), 1, { anchor: 9999, head: 9999 }).draft,
    );
    expect(restored?.doc).toEqual(plainComposerDoc("hi"));
    expect(restored?.selection).toEqual({ anchor: 1, head: 1 });
  });
  it("migrates legacy composerReference nodes saved before the pill merge", () => {
    const docId = uuid(1);
    const folderId = uuid(2);
    const legacy = {
      revision: 3,
      selection: { anchor: 1, head: 1 },
      ownedUploads: [],
      doc: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "See " },
              {
                type: "composerReference",
                attrs: {
                  reference: {
                    kind: "document",
                    documentId: docId,
                    uri: "kb/notes.md",
                    label: "notes.md",
                    displayText: "my notes",
                    imageCapable: false,
                    upload: null,
                  },
                },
              },
              { type: "text", text: " and " },
              {
                type: "composerReference",
                attrs: {
                  reference: {
                    kind: "folder",
                    folderId,
                    uri: "kb/World",
                    label: "World",
                  },
                },
              },
            ],
          },
        ],
      },
    };
    const restored = parseRestorableComposerDraft(legacy);
    expect(restored).not.toBeNull();
    if (!restored) return;
    const message = serializeComposerDraft(restored.doc);
    expect(message.text).toBe("See [my notes](/kb/notes.md) and [World](/kb/World/)");
    expect(message.references).toEqual([
      { kind: "document", documentId: docId, uri: "kb/notes.md", purpose: "reference" },
      { kind: "folder", folderId, uri: "kb/World" },
    ]);
  });
});

it("projects unique owned uploads in occurrence order without changing the submitted message", () => {
  const docId = uuid(10);
  const upload = {
    intakeId: "intake-1",
    documentId: docId,
    uri: "kb/notes.md",
  };
  const reference = {
    kind: "document" as const,
    documentId: docId,
    uri: upload.uri,
    label: "notes",
    imageCapable: false,
    uploadIntakeId: null,
  };
  const doc = plainComposerDoc("Compare ");
  doc.content?.[0]?.content?.push(
    ...[
      reference,
      { ...reference, uploadIntakeId: upload.intakeId },
      { ...reference, uploadIntakeId: upload.intakeId },
    ].map((value) => composerReferenceContent(value)),
  );
  const message = serializeComposerDraft(doc, 7, { anchor: 2, head: 2 });
  expect(message.draft).toEqual({
    doc,
    revision: 7,
    selection: { anchor: 2, head: 2 },
    ownedUploads: [upload],
  });
  expect(message.text).toBe(
    "Compare [notes](/kb/notes.md)[notes](/kb/notes.md)[notes](/kb/notes.md)",
  );
  expect(message.references).toEqual([
    {
      kind: "document",
      documentId: upload.documentId,
      uri: upload.uri,
      purpose: "upload",
      intakeId: upload.intakeId,
    },
  ]);
});
