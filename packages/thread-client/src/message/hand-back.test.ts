import type { UserMessageBlock } from "@meridian/contracts/protocol";
import { describe, expect, it } from "vitest";
import { buildMessageDoc } from "./build";
import { chatReferenceResolver, composerDocFromHandedBack, prependMessageDoc } from "./hand-back";
import { serializeMessageDoc } from "./serialize";
import type { ReferenceNodeInput } from "./types";

const scope = {
  projectId: "p1",
  userId: "u1",
  work: { id: "w1", handle: null },
  rootThreadId: "t1",
  rootThreadRef: "c1",
} as never;
const resolve = chatReferenceResolver(scope);

const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, "0")}`;

const reference = (id: number, name: string, imageCapable: boolean): ReferenceNodeInput => ({
  kind: "document",
  documentId: uuid(id),
  uri: `.meridian/chats/c1/scratch/${name}` as never,
  label: `the [${name}]`,
  imageCapable,
  uploadIntakeId: null,
});

describe("hand-back composer content", () => {
  it("round-trips every block shape: serializing the composer document gives the blocks handed back", () => {
    const sent = serializeMessageDoc(
      buildMessageDoc({
        text: "Rework this\nthen that",
        skills: [{ slug: "tighten", name: "Tighten", description: "Tighten prose" }],
        references: [
          reference(1, "hero.png", true),
          reference(2, "notes.md", false),
          {
            kind: "folder",
            folderId: uuid(3),
            uri: ".meridian/chats/c1/scratch/World" as never,
            label: "World",
          },
        ],
      }),
    ).blocks;
    expect(sent.some((block) => block.type === "image")).toBe(true);
    const returned = composerDocFromHandedBack([{ userTurnId: "m1", blocks: [...sent] }], resolve);
    expect(serializeMessageDoc(returned).blocks).toEqual(sent);
    const chips = JSON.stringify(returned).match(/"type":"reference"/g);
    expect(chips).toHaveLength(3);
    expect(JSON.stringify(returned)).toContain('"imageCapable":true');
    expect(resolve({ documentId: "doc-m", uri: "manuscript/Chapter 1" as never })).toBe(true);
    const foreign: UserMessageBlock[] = [
      {
        type: "reference",
        kind: "document",
        text: "[x](/manuscript/@other/x.md)",
        documentId: "doc-f",
        uri: "manuscript/@other/x.md" as never,
      },
    ];
    expect(
      serializeMessageDoc(
        composerDocFromHandedBack([{ userTurnId: "f", blocks: foreign }], resolve),
      ),
    ).toMatchObject({ text: "[x](/manuscript/@other/x.md)", references: [] });

    const other: UserMessageBlock[] = [
      {
        type: "reference",
        kind: "document",
        text: "[x](/.meridian/chats/c9/scratch/x.md)",
        documentId: "doc-o",
        uri: ".meridian/chats/c9/scratch/x.md" as never,
      },
    ];
    expect(
      serializeMessageDoc(composerDocFromHandedBack([{ userTurnId: "o", blocks: other }], resolve)),
    ).toMatchObject({ text: "[x](/.meridian/chats/c9/scratch/x.md)", references: [] });

    const plain: UserMessageBlock[] = [
      {
        type: "reference",
        kind: "document",
        text: "[sketch](/.meridian/chats/c1/scratch/sketch)",
        documentId: uuid(4),
        uri: ".meridian/chats/c1/scratch/sketch" as never,
      },
      { type: "image", documentId: uuid(4), uri: ".meridian/chats/c1/scratch/sketch" as never },
    ];
    const kept = composerDocFromHandedBack([{ userTurnId: "s", blocks: plain }], resolve);
    expect(serializeMessageDoc(kept).blocks).toEqual(plain);
    expect(JSON.stringify(kept)).toContain('"imageCapable":true');

    const bare: UserMessageBlock[] = [
      { type: "image", documentId: uuid(5), uri: ".meridian/chats/c1/scratch/x.png" as never },
    ];
    const alone = serializeMessageDoc(
      composerDocFromHandedBack([{ userTurnId: "m", blocks: bare }], resolve),
    );
    expect(alone.blocks.map((block) => block.type)).toEqual(["reference", "image"]);
  });

  it("keeps send order with one blank line between messages, above what was typed", () => {
    const message = (id: string, text: string) => ({
      userTurnId: id,
      blocks: [{ type: "text", text }] as UserMessageBlock[],
    });
    const returned = composerDocFromHandedBack(
      [message("m2", "second"), message("m3", "third")],
      resolve,
    );
    expect(serializeMessageDoc(returned).text).toBe("second\n\nthird");
    const typed = buildMessageDoc({ text: "typed words" });
    const merged = prependMessageDoc(returned, typed);
    expect(serializeMessageDoc(merged).text).toBe("second\n\nthird\n\ntyped words");
    expect(merged.content?.slice(-1)).toEqual(typed.content);
    expect(
      serializeMessageDoc(prependMessageDoc(returned, buildMessageDoc({ text: "" }))).text,
    ).toBe("second\n\nthird");
  });
});
