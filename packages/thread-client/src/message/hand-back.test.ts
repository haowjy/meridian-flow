import type { UserMessageBlock } from "@meridian/contracts/protocol";
import { describe, expect, it } from "vitest";
import { buildMessageDoc } from "./build";
import { composerDocFromHandedBack, prependMessageDoc } from "./hand-back";
import { serializeMessageDoc } from "./serialize";
import type { ReferenceNodeInput } from "./types";

const uuid = (n: number) => `01900000-0000-7000-8000-${String(n).padStart(12, "0")}`;

const reference = (id: number, name: string): ReferenceNodeInput => ({
  kind: "document",
  documentId: uuid(id),
  uri: `.meridian/chats/c1/scratch/${name}` as never,
  label: `the [${name}]`,
});

describe("hand-back composer content", () => {
  it("round-trips every block shape: serializing the composer document gives the blocks handed back", () => {
    const sent = serializeMessageDoc(
      buildMessageDoc({
        text: "Rework this\nthen that",
        skills: [{ slug: "tighten", name: "Tighten", description: "Tighten prose" }],
        references: [
          reference(1, "hero.png"),
          reference(2, "notes.md"),
          {
            kind: "folder",
            folderId: uuid(3),
            uri: ".meridian/chats/c1/scratch/World" as never,
            label: "World",
          },
        ],
      }),
    ).blocks;
    const returned = composerDocFromHandedBack([{ userTurnId: "m1", blocks: [...sent] }]);
    expect(serializeMessageDoc(returned).blocks).toEqual(sent);
    const chips = JSON.stringify(returned).match(/"type":"reference"/g);
    expect(chips).toHaveLength(3);

    const mount: UserMessageBlock[] = [
      {
        type: "reference",
        kind: "document",
        text: "[ana.md](~/spaces/worldbible/chars/ana.md)",
        documentId: uuid(6),
        uri: "~/spaces/worldbible/chars/ana.md" as never,
      },
    ];
    const keptMount = composerDocFromHandedBack([{ userTurnId: "mount", blocks: mount }]);
    expect(JSON.stringify(keptMount).match(/"type":"reference"/g)).toHaveLength(1);
    expect(serializeMessageDoc(keptMount).blocks).toEqual(mount);

    const malformedId: UserMessageBlock[] = [
      {
        type: "reference",
        kind: "document",
        text: "[x](/manuscript/x.md)",
        documentId: "not-a-uuid",
        uri: "manuscript/x.md" as never,
      },
    ];
    expect(
      serializeMessageDoc(composerDocFromHandedBack([{ userTurnId: "f", blocks: malformedId }])),
    ).toMatchObject({ text: "[x](/manuscript/x.md)", references: [] });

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
    const kept = composerDocFromHandedBack([{ userTurnId: "s", blocks: plain }]);
    expect(serializeMessageDoc(kept).blocks).toEqual([plain[0]]);

    const bare: UserMessageBlock[] = [
      { type: "image", documentId: uuid(5), uri: ".meridian/chats/c1/scratch/x.png" as never },
    ];
    const alone = serializeMessageDoc(
      composerDocFromHandedBack([{ userTurnId: "m", blocks: bare }]),
    );
    expect(alone.blocks.map((block) => block.type)).toEqual(["reference"]);
  });

  it("rebuilds bold, lists, and code blocks through the document markdown parser", () => {
    const blocks: UserMessageBlock[] = [
      { type: "text", text: "Keep **bold** and *italic* with " },
      {
        type: "reference",
        kind: "document",
        text: "[ch1.md](/manuscript/ch1.md)",
        documentId: uuid(10),
        uri: "manuscript/ch1.md" as never,
      },
      { type: "text", text: "\n\n- first item\n- second item\n\n```ts\nconst x = 1;\n```" },
    ];
    const doc = composerDocFromHandedBack([{ userTurnId: "fmt", blocks }]);
    const types = (doc.content ?? []).map((node) => node.type);
    expect(types).toContain("code_block");
    expect(JSON.stringify(doc)).toContain('"type":"strong"');
    expect(JSON.stringify(doc)).toContain('"type":"em"');
    expect(JSON.stringify(doc)).toContain('"path":"-"');
    expect(serializeMessageDoc(doc).blocks).toEqual(blocks);
  });

  it("keeps send order with one blank line between messages, above what was typed", () => {
    const message = (id: string, text: string) => ({
      userTurnId: id,
      blocks: [{ type: "text", text }] as UserMessageBlock[],
    });
    const returned = composerDocFromHandedBack([message("m2", "second"), message("m3", "third")]);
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
