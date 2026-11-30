import { afterEach, assert, describe, expect, it } from "vitest";
import { applyBlocks, changedBlocks, discardBlocks, undoPress } from "./changes.js";
import { decodeEnvelope } from "./envelope.js";
import { inText, scoped } from "./handles.js";
import { editSince, undoEdits } from "./invert.js";
import { freshPeerId, freshServerPeerId } from "./peer.js";
import { readDocument } from "./read.js";
import { RoomDocs } from "./room-docs.js";
import type { ShapeBlock, ShapeSchema } from "./shape.js";
import { encodeChanges, writeDocument } from "./write.js";

const shape: ShapeSchema = {
  root: "doc",
  node: (name) =>
    name === "doc" || name === "paragraph"
      ? {
          textblock: name === "paragraph",
          fillable: name === "doc",
          required: false,
          accepts: (child) => child === "paragraph",
          allowsMark: (mark) => mark === "bold",
          allowsInline: () => false,
        }
      : undefined,
  styles: { bold: { expand: "after" } },
  exclusiveMarks: new Set(),
};

const rooms: RoomDocs[] = [];
function keep(docs: RoomDocs): RoomDocs {
  rooms.push(docs);
  return docs;
}

afterEach(() => {
  for (const docs of rooms.splice(0).reverse()) docs.free();
});

function paragraph(id: string, text: string, bold = false): ShapeBlock {
  return {
    kind: "text",
    id,
    node: "paragraph",
    attrs: {},
    inline: [{ kind: "text", text, marks: bold ? { bold: true } : {} }],
  };
}

function fixture() {
  const live = keep(RoomDocs.create(shape, freshServerPeerId()));
  writeDocument(live, [paragraph("a", "burnt incense"), paragraph("b", "clear sky")]);
  const draft = keep(RoomDocs.draftOf(live, freshServerPeerId()));
  writeDocument(draft, [paragraph("a", "a storm", true), paragraph("b", "dark cloud")]);
  const stale = () => keep(draft.fork(freshPeerId()));
  return { live, draft, stale };
}

function textDoc(docs: RoomDocs, id: string) {
  const doc = docs.textOf(id);
  assert(doc);
  return doc;
}

const text = (docs: RoomDocs, id: string) => inText(textDoc(docs, id), (doc) => doc.toString());
const chars = (docs: RoomDocs, id: string) =>
  inText(textDoc(docs, id), (doc) =>
    Array.from({ length: doc.length }, (_, i) => {
      const cursor = doc.getCursor(i, 0);
      assert(cursor);
      return scoped(cursor, (unit) => unit.pos());
    }),
  );
const pending = (docs: RoomDocs) => changedBlocks(docs).flatMap(({ blocks }) => blocks);
function apply(draft: RoomDocs) {
  assert(draft.live);
  return applyBlocks(draft, "all", { liveVersion: draft.live.version() });
}

describe("Discard", () => {
  it("inherits Live characters through a rewrite and its Undo", () => {
    const { live, draft } = fixture();
    const clean = () => {
      expect(pending(draft)).toEqual([]);
      expect(chars(draft, "a")).toEqual(chars(live, "a"));
    };
    discardBlocks(draft, "all");
    clean();
    const before = live.version();
    const edits = writeDocument(live, [paragraph("a", "fresh rain"), paragraph("b", "clear sky")]);
    const edit = editSince(
      live,
      before,
      edits.map(({ key }) => key),
    );
    draft.forward();
    clean();
    undoEdits(live, [edit]);
    draft.forward();
    clean();
    expect(text(live, "a")).toBe("burnt incense");
  });

  it("applies a redraft without any of the discarded words", () => {
    const { live, draft } = fixture();
    discardBlocks(draft, "all");
    writeDocument(draft, [paragraph("a", "fresh rain"), paragraph("b", "clear sky")]);
    apply(draft);
    expect(text(live, "a")).toBe("fresh rain");
    expect(text(live, "b")).toBe("clear sky");
    expect(pending(draft)).toEqual([]);
  });

  it("takes only the stale paragraph that got a late write", () => {
    const { draft, stale } = fixture();
    const offline = stale();
    const before = offline.version();
    const tab = stale();
    const press = discardBlocks(draft, "all");
    tab.importBatch(decodeEnvelope(encodeChanges(press.fork)));
    draft.importBatch(offline.exportSince());
    expect(pending(draft)).toEqual([]);
    writeDocument(offline, [paragraph("a", "a storm rolling", true), paragraph("b", "dark cloud")]);
    const result = draft.importBatch(offline.exportSince(before));
    expect(pending(draft)).toEqual(["a"]);
    expect(text(draft, "a")).toBe("a storm rolling");
    expect(text(draft, "b")).toBe("clear sky");
    tab.importBatch(decodeEnvelope(encodeChanges(result.restore)));
    expect(text(tab, "a")).toBe("a storm rolling");
    expect(text(tab, "b")).toBe("clear sky");
  });

  it("does not treat Live ops or applied draft ops as late draft typing", () => {
    const { live, draft, stale } = fixture();
    const offline = stale();
    assert(offline.live);
    discardBlocks(draft, "all");

    const other = keep(RoomDocs.draftOf(live, freshServerPeerId()));
    writeDocument(other, [paragraph("a", "burnt incense in Live"), paragraph("b", "clear sky")]);
    apply(other);
    offline.live.importBatch(live.exportSince(offline.live.version()));
    writeDocument(offline.live, [
      paragraph("a", "burnt incense in Live, offline"),
      paragraph("b", "clear sky"),
    ]);
    offline.forward();

    draft.importBatch(offline.exportSince());
    expect(pending(draft)).toEqual([]);
    expect(text(draft, "a")).toBe("burnt incense in Live");
    live.importBatch(offline.live.exportSince(live.version()));
    draft.forward();
    expect(text(draft, "a")).toBe("burnt incense in Live, offline");
    expect(pending(draft)).toEqual([]);
  });

  it("Undo restores the earlier paragraph and merges the draft's later words", () => {
    const { live, draft } = fixture();
    const tab = keep(draft.fork(freshPeerId()));
    const press = discardBlocks(draft, "all");
    tab.importBatch(decodeEnvelope(encodeChanges(press.fork)));
    const edits = writeDocument(tab, [
      paragraph("a", "burnt incense tomorrow"),
      paragraph("b", "clear sky"),
    ]);
    draft.importBatch(decodeEnvelope(encodeChanges(edits)));
    const undone = undoPress(draft, press.pressed);
    tab.importBatch(decodeEnvelope(encodeChanges(undone.fork)));
    expect(text(draft, "a")).toMatch(/a storm/);
    expect(text(draft, "a")).toMatch(/tomorrow/);
    expect(text(tab, "a")).toBe(text(draft, "a"));
    expect(readDocument(draft)[0]).toMatchObject({
      inline: expect.arrayContaining([expect.objectContaining({ marks: { bold: true } })]),
    });
    expect(text(draft, "b")).toBe("dark cloud");
    expect(text(live, "a")).toBe("burnt incense");
  });
});
