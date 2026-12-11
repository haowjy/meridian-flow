import { spellDocumentHref } from "@meridian/contracts";
import type { UserTurnAdmissionInput } from "@meridian/contracts/protocol";
import { formatMarkdownLink } from "@meridian/markup/links";
import { describe, expect, it, vi } from "vitest";
import type { ProjectContextAvailabilityPort } from "../../context/index.js";
import type { AdmissionRecord, AdmissionWriterProducer } from "./user-turn-admission.js";
import {
  AdmissionConflictError,
  canonicalAdmissionFingerprint,
  createUserTurnAdmission,
  InvalidAdmissionError,
  parseSubmittedReferences,
  parseUserMessageBlocks,
} from "./user-turn-admission.js";

const actor = "11111111-1111-4111-8111-111111111111" as never;
const threadId = "22222222-2222-4222-8222-222222222222" as never;
const documentId = "33333333-3333-4333-8333-333333333333" as never;
const folderId = "33333333-3333-4333-8333-333333333334" as never;
const projectId = "44444444-4444-4444-8444-444444444444" as never;
const uri = ".meridian/chats/c1/uploads/map.png";
const occurrenceText = "[map](/.meridian/chats/c1/uploads/map.png)";

function input(overrides: Partial<UserTurnAdmissionInput> = {}): UserTurnAdmissionInput {
  return {
    actorUserId: actor,
    threadId,
    submissionId: "submission-1",
    blocks: [
      { type: "text", text: "see " },
      { type: "reference", kind: "document", text: occurrenceText, documentId, uri },
      { type: "image", documentId, uri },
      { type: "reference", kind: "document", text: occurrenceText, documentId, uri },
      { type: "image", documentId, uri },
    ],
    references: [
      { kind: "document" as const, documentId, uri, purpose: "upload", intakeId: "intake-1" },
    ],
    ...overrides,
  };
}

function accepted() {
  return {
    kind: "accepted" as const,
    threadId,
    submissionId: "submission-1",
    userTurnId: "55555555-5555-4555-8555-555555555555" as never,
    runStateVersion: null,
    resumeAfterSeq: "4",
    snapshotFloorNextSeq: "9",
  };
}

function availableResolution(resolvedUri = uri) {
  return {
    kind: "available" as const,
    documentId,
    authority: { kind: "work" as const, projectId, workId: "no-work", workHandle: null },
    entry: {
      kind: "file" as const,
      entryId: documentId,
      uri: resolvedUri,
      editable: false,
      disposition: "binary" as const,
      fileType: "image" as const,
      mimeType: "image/png",
      scope: { kind: "work" as const, projectId, workId: "no-work" },
      sourceId: "source",
      parentId: "source",
      name: "map.png",
      path: ["map.png"],
      provisionalName: false,
    },
  };
}

function harness(
  existing: AdmissionRecord | null = null,
  resolutions: readonly unknown[] = [availableResolution()],
  chatUploadMatches = true,
  authorizeActivatedSkills?: (input: {
    threadId: string;
    slugs: readonly string[];
  }) => Promise<readonly string[]>,
) {
  const lookup = vi.fn(async () => existing);
  let capturedStart: Parameters<AdmissionWriterProducer["enqueue"]>[0] | null = null;
  const producer: AdmissionWriterProducer["enqueue"] = async (start) => {
    capturedStart = start;
    return accepted();
  };
  const placedNodes = vi.fn(
    async (): Promise<Awaited<ReturnType<ProjectContextAvailabilityPort["placed"]>>> => {
      const found = (resolutions as { kind: string; documentId: string }[]).filter(
        (resolution) => resolution.kind === "available",
      );
      return {
        documents: new Map(found.map((resolution) => [resolution.documentId, resolution])) as never,
        folders: new Map(),
        inconsistent: new Set(
          (resolutions as { kind: string; documentId: string }[])
            .filter((resolution) => resolution.kind === "indeterminate")
            .map((resolution) => resolution.documentId),
        ),
      };
    },
  );
  const availability: ProjectContextAvailabilityPort = {
    placed: placedNodes,
    async held() {
      return null;
    },
  };
  const threadProject = vi.fn(async () => projectId);
  const service = createUserTurnAdmission({
    chatMedia: { admit: async () => IMAGE_FACTS },
    records: {
      lookup,
      retire: vi.fn(async (request) => ({
        kind: "retired" as const,
        submissionId: request.submissionId,
        code: "retired" as const,
      })),
    },
    availability,
    threadProject,
    verifyChatUpload: vi.fn(async () => chatUploadMatches),
    authorizeActivatedSkills,
    producer: { enqueue: producer },
  });
  return {
    service,
    lookup,
    producer,
    availability,
    placedNodes,
    threadProject,
    captured: () => capturedStart,
  };
}

const IMAGE_FACTS = { mediaType: "image/png", sizeBytes: 5, name: "image.png" };

describe("UserTurnAdmission", () => {
  it("parses ordered occurrences and normalizes extra fields", () => {
    const parsed = parseUserMessageBlocks(input().blocks);
    expect(parsed.map((block) => block.type)).toEqual([
      "text",
      "reference",
      "image",
      "reference",
      "image",
    ]);
    expect(parseUserMessageBlocks([{ type: "text", text: "hi", extra: true }])).toEqual([
      { type: "text", text: "hi" },
    ]);
    for (const invalid of [
      { type: "reference", kind: "document", text: "", documentId, uri },
      { type: "reference", kind: "document", text: occurrenceText, documentId: "invalid", uri },
      {
        type: "reference",
        kind: "document",
        text: occurrenceText,
        documentId,
        uri: ".meridian/chats/c1/uploads//map.png",
      },
      { type: "reference", kind: "document", text: occurrenceText, documentId },
    ]) {
      expect(() => parseUserMessageBlocks([invalid])).toThrow(InvalidAdmissionError);
    }
    expect(() =>
      parseSubmittedReferences([
        { kind: "document" as const, documentId, uri, purpose: "reference" },
        { kind: "document" as const, documentId, uri, purpose: "upload", intakeId: "intake" },
      ]),
    ).toThrow(InvalidAdmissionError);
  });

  it("fingerprints occurrence spelling, identity, order, multiplicity, images, and provenance", async () => {
    const alternateId = "77777777-7777-4777-8777-777777777777" as never;
    const base = input();
    const parsed = parseUserMessageBlocks(base.blocks);
    const fingerprint = canonicalAdmissionFingerprint({ ...base, blocks: parsed });
    const variants: UserTurnAdmissionInput[] = [
      input({
        blocks: [
          { type: "text", text: "see " },
          {
            type: "reference",
            kind: "document",
            text: "[Map](/.meridian/chats/c1/uploads/map.png)",
            documentId,
            uri,
          },
          { type: "image", documentId, uri },
          { type: "reference", kind: "document", text: occurrenceText, documentId, uri },
          { type: "image", documentId, uri },
        ],
      }),
      input({
        blocks: parsed.map((block) =>
          block.type === "text" ? block : { ...block, documentId: alternateId },
        ),
        references: [
          {
            kind: "document" as const,
            documentId: alternateId,
            uri,
            purpose: "upload",
            intakeId: "intake-1",
          },
        ],
      }),
      input({
        blocks: [
          { type: "text", text: "see " },
          { type: "reference", kind: "document", text: occurrenceText, documentId, uri },
          { type: "image", documentId, uri },
        ],
      }),
      input({
        blocks: [
          { type: "text", text: "see " },
          { type: "reference", kind: "document", text: occurrenceText, documentId, uri },
          { type: "reference", kind: "document", text: occurrenceText, documentId, uri },
          { type: "image", documentId, uri },
        ],
      }),
      input({ references: [{ kind: "document" as const, documentId, uri, purpose: "reference" }] }),
    ];
    for (const variant of variants) {
      const variantFingerprint = canonicalAdmissionFingerprint({
        ...variant,
        blocks: parseUserMessageBlocks(variant.blocks),
        references: parseSubmittedReferences(variant.references),
      });
      expect(variantFingerprint).not.toBe(fingerprint);
    }
    const orderedBlocks = [
      {
        type: "reference" as const,
        kind: "document" as const,
        text: occurrenceText,
        documentId,
        uri,
      },
      {
        type: "reference" as const,
        kind: "document" as const,
        text: "[map](/.meridian/chats/c1/uploads/alternate.png)",
        documentId: alternateId,
        uri: ".meridian/chats/c1/uploads/alternate.png",
      },
    ];
    const orderedReferences = [
      { kind: "document" as const, documentId, uri, purpose: "reference" as const },
      {
        documentId: alternateId,
        uri: ".meridian/chats/c1/uploads/alternate.png",
        kind: "document" as const,
        purpose: "reference" as const,
      },
    ];
    expect(
      canonicalAdmissionFingerprint({
        actorUserId: actor,
        threadId,
        blocks: orderedBlocks,
        references: orderedReferences,
      }),
    ).not.toBe(
      canonicalAdmissionFingerprint({
        actorUserId: actor,
        threadId,
        blocks: [...orderedBlocks].reverse(),
        references: orderedReferences,
      }),
    );

    const replay = harness({ state: "accepted", fingerprint, response: accepted() }, []);
    await expect(
      replay.service.admit(variants[1] as UserTurnAdmissionInput),
    ).rejects.toBeInstanceOf(AdmissionConflictError);
    expect(replay.availability.placed).not.toHaveBeenCalled();
  });

  it("authorizes stable ID plus canonical URI and preserves ordered occurrences", async () => {
    const h = harness();
    await expect(h.service.admit(input())).resolves.toMatchObject({ kind: "accepted" });
    const start = h.captured();
    expect(start).not.toBeNull();
    if (!start) throw new Error("starter was not called");
    expect(start.blocks.map((block) => block.type)).toEqual([
      "text",
      "reference",
      "image",
      "reference",
      "image",
    ]);
    expect(start.references).toEqual([
      {
        kind: "document" as const,
        documentId,
        uri,
        purpose: "upload",
        intakeId: "intake-1",
        relationship: "created",
      },
    ]);
    expect(h.availability.placed).toHaveBeenCalledTimes(1);
    expect(h.availability.placed).toHaveBeenCalledWith(
      { projectId, documentIds: [documentId], folderIds: [] },
      { userId: actor },
    );

    const folderUri = "manuscript/Act 1";
    const folderText = formatMarkdownLink(
      "Act 1",
      spellDocumentHref(null, { kind: "folder", uri: folderUri }),
    );
    const folderEntry = {
      entry: {
        kind: "folder" as const,
        entryId: folderId,
        sourceId: "source",
        parentId: "source",
        scope: { kind: "project" as const, projectId },
        name: "Act 1",
        path: ["Act 1"],
        uri: folderUri,
        hasChildren: true,
      },
    };
    const folderInput = input({
      blocks: [{ type: "reference", kind: "folder", text: folderText, folderId, uri: folderUri }],
      references: [{ kind: "folder", folderId, uri: folderUri }],
    });
    const admitted = harness();
    admitted.placedNodes.mockResolvedValueOnce({
      documents: new Map(),
      folders: new Map([[folderId, folderEntry]]) as never,
      inconsistent: new Set(),
    });
    await admitted.service.admit(folderInput);
    expect(admitted.captured()).toMatchObject({
      blocks: [{ kind: "folder", folderId, uri: folderUri }],
      references: [{ kind: "folder", folderId, uri: folderUri, relationship: "reading" }],
    });

    const moved = harness();
    moved.placedNodes.mockResolvedValueOnce({
      documents: new Map(),
      folders: new Map([
        [folderId, { entry: { ...folderEntry.entry, uri: "manuscript/Act 2" } }],
      ]) as never,
      inconsistent: new Set(),
    });
    await moved.service.admit(folderInput);
    expect(moved.captured()).toMatchObject({
      blocks: [
        {
          kind: "folder",
          folderId,
          uri: "manuscript/Act 2",
          text: formatMarkdownLink(
            "Act 1",
            spellDocumentHref(null, { kind: "folder", uri: "manuscript/Act 2" }),
          ),
        },
      ],
      references: [{ kind: "folder", folderId, uri: "manuscript/Act 2", relationship: "reading" }],
    });
  });

  it.each([
    [
      "indeterminate",
      [
        {
          kind: "indeterminate",
          documentId,
          checkedGeneration: "1",
          reason: "identity_inconsistent",
        },
      ],
      true,
    ],
    ["upload identity mismatch", [availableResolution()], false],
  ])(
    "degrades %s identity in place without veto or retargeting",
    async (_label, resolutions, chatUploadMatches) => {
      const withUploadImage = harness(null, resolutions, chatUploadMatches);
      await expect(withUploadImage.service.admit(input())).resolves.toMatchObject({
        kind: "accepted",
      });
      expect(withUploadImage.captured()?.blocks).toEqual([
        { type: "text", text: "see " },
        {
          type: "reference",
          kind: "document",
          text: occurrenceText,
          documentId,
          uri,
          unavailable: true,
        },
        {
          type: "reference",
          kind: "document",
          text: occurrenceText,
          documentId,
          uri,
          unavailable: true,
        },
      ]);
      expect(withUploadImage.captured()?.references).toEqual([]);
      expect(withUploadImage.captured()?.text).toBe(`see ${occurrenceText}${occurrenceText}`);
      expect(withUploadImage.availability.placed).toHaveBeenCalledTimes(1);

      const h = harness(null, resolutions, chatUploadMatches);
      const mentionsOnly = input({
        blocks: (input().blocks as { type: string }[]).filter((block) => block.type !== "image"),
      });
      await expect(h.service.admit(mentionsOnly)).resolves.toMatchObject({ kind: "accepted" });
      expect(h.captured()?.blocks).toEqual([
        { type: "text", text: "see " },
        { type: "text", text: "map" },
        { type: "text", text: "map" },
      ]);
      expect(h.captured()?.references).toEqual([]);
      expect(
        h
          .captured()
          ?.blocks.filter((block) => block.type === "text" || block.type === "reference")
          .map((block) => block.text)
          .join(""),
      ).toBe("see mapmap");
      expect(h.availability.placed).toHaveBeenCalledTimes(1);
    },
  );

  it("admits a New-chat upload by identity and records the address it now has, whatever its name", async () => {
    const h = harness(null, [availableResolution(".meridian/chats/c1/uploads/moved.png")]);
    await expect(h.service.admit(input())).resolves.toMatchObject({ kind: "accepted" });
    const moved = "[map](/.meridian/chats/c1/uploads/moved.png)";
    expect(h.captured()?.blocks).toEqual([
      { type: "text", text: "see " },
      {
        type: "reference",
        kind: "document",
        text: moved,
        documentId,
        uri: ".meridian/chats/c1/uploads/moved.png",
      },
      { type: "image", documentId, uri: ".meridian/chats/c1/uploads/moved.png", ...IMAGE_FACTS },
      {
        type: "reference",
        kind: "document",
        text: moved,
        documentId,
        uri: ".meridian/chats/c1/uploads/moved.png",
      },
      { type: "image", documentId, uri: ".meridian/chats/c1/uploads/moved.png", ...IMAGE_FACTS },
    ]);

    const refOnly = harness(null, [availableResolution("manuscript/renamed.png")]);
    await expect(
      refOnly.service.admit(
        input({
          blocks: [
            { type: "text", text: "see " },
            {
              type: "reference",
              kind: "document",
              text: "[map](/manuscript/old.png)",
              documentId,
              uri: "manuscript/old.png",
            },
          ],
          references: [
            { kind: "document", documentId, uri: "manuscript/old.png", purpose: "reference" },
          ],
        }),
      ),
    ).resolves.toMatchObject({ kind: "accepted" });
    expect(refOnly.captured()?.blocks).toEqual([
      { type: "text", text: "see " },
      {
        type: "reference",
        kind: "document",
        text: "[map](/manuscript/renamed.png)",
        documentId,
        uri: "manuscript/renamed.png",
      },
      { type: "image", documentId, uri: "manuscript/renamed.png", ...IMAGE_FACTS },
    ]);
    expect(refOnly.captured()?.references).toEqual([
      {
        kind: "document",
        documentId,
        uri: "manuscript/renamed.png",
        purpose: "reference",
        relationship: "reading",
      },
    ]);
    expect(h.captured()?.text).toBe(`see ${moved}${moved}`);
    expect(h.captured()?.references).toEqual([
      {
        documentId,
        uri: ".meridian/chats/c1/uploads/moved.png",
        kind: "document" as const,
        purpose: "upload",
        intakeId: "intake-1",
        relationship: "created",
      },
    ]);

    for (const name of ["my seal.png", "Issue #3.png", "100% Done.png", "a (b).png"]) {
      const chatUri = `.meridian/chats/c1/uploads/${name}`;
      const spelled = (target: string) =>
        formatMarkdownLink(name, spellDocumentHref(null, { kind: "document", uri: target }));
      const h = harness(null, [availableResolution(chatUri)]);
      const bare = `.meridian/uploads/${name}`;
      await h.service.admit(
        input({
          blocks: [
            { type: "reference", kind: "document", text: spelled(bare), documentId, uri: bare },
            { type: "image", documentId, uri: bare },
          ],
          references: [
            {
              kind: "document",
              documentId,
              uri: bare,
              purpose: "upload",
              intakeId: "intake-1",
            },
          ],
        }),
      );
      expect(h.captured()?.blocks[0]).toMatchObject({ text: spelled(chatUri), uri: chatUri });
      expect(h.captured()?.text).toBe(spelled(chatUri));
    }
  });

  it("rejects invalid membership and image pairing", async () => {
    const h = harness();
    await expect(
      h.service.admit(
        input({
          blocks: [{ type: "reference", kind: "document", text: occurrenceText, documentId, uri }],
          references: [],
        }),
      ),
    ).rejects.toBeInstanceOf(InvalidAdmissionError);
    await expect(
      h.service.admit(
        input({
          blocks: [
            { type: "text", text: "see " },
            { type: "image", documentId, uri },
            { type: "reference", kind: "document", text: occurrenceText, documentId, uri },
          ],
        }),
      ),
    ).rejects.toBeInstanceOf(InvalidAdmissionError);
  });

  it("authorizes activated skill slugs and degrades unavailable ones", async () => {
    const authorize = vi.fn(async ({ slugs }: { slugs: readonly string[] }) =>
      slugs.filter((slug) => slug !== "missing-skill"),
    );
    const acceptedHarness = harness(null, [availableResolution()], true, authorize);
    await acceptedHarness.service.admit(
      input({
        blocks: [{ type: "text", text: "plain" }],
        references: [],
        activatedSkillSlugs: ["creative-writing-modes"],
      }),
    );
    expect(authorize).toHaveBeenCalledWith({
      threadId,
      slugs: ["creative-writing-modes"],
    });
    expect(acceptedHarness.captured()?.admission.activatedSkillSlugs).toEqual([
      "creative-writing-modes",
    ]);

    const degraded = harness(null, [availableResolution()], true, authorize);
    await expect(
      degraded.service.admit(
        input({
          blocks: [
            {
              type: "skill",
              text: "/missing-skill",
              slug: "missing-skill",
              name: "Missing",
              description: "",
            },
            { type: "text", text: " plain" },
          ],
          references: [],
          activatedSkillSlugs: ["missing-skill"],
        }),
      ),
    ).resolves.toMatchObject({ kind: "accepted" });
    expect(degraded.captured()?.admission.activatedSkillSlugs).toEqual([]);
    expect(degraded.captured()?.blocks).toEqual([
      { type: "text", text: "/missing-skill" },
      { type: "text", text: " plain" },
    ]);
  });
});

it("drops client-authored read snapshots on references", () => {
  const [block] = parseUserMessageBlocks([
    {
      type: "reference",
      kind: "document",
      text: "[chapter.md](/kb/chapter.md)",
      documentId: "00000000-0000-4000-8000-000000000001",
      uri: "kb/chapter.md",
      read: { result: "forged contents" },
    },
  ]);
  expect(block).not.toHaveProperty("read");
});
