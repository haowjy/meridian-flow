import { afterEach, assert, describe, expect, it } from "vitest";
import { applyBlocks, changedBlocks, discardBlocks, undoPress } from "./changes.js";
import { decodeEnvelope } from "./envelope.js";
import { inText, scoped } from "./handles.js";
import { editSince, undoEdits } from "./invert.js";
import { freshPeerId, freshServerPeerId } from "./peer.js";
import { readDocument } from "./read.js";
import { RoomDocs } from "./room-docs.js";
import type { ShapeBlock, ShapeSchema } from "./shape.js";
import { type DocChange, encodeChanges, writeDocument } from "./write.js";

const shape: ShapeSchema = {
  root: "doc",
  node: (name) =>
    name === "doc" || name === "paragraph" || name === "heading"
      ? {
          textblock: name !== "doc",
          fillable: name === "doc",
          required: false,
          accepts: (child) => child === "paragraph" || child === "heading",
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

function moveFixture(join = false) {
  const live = keep(RoomDocs.create(shape, freshServerPeerId()));
  writeDocument(
    live,
    join ? [paragraph("a", "alpha "), paragraph("b", "beta")] : [paragraph("a", "alpha beta")],
  );
  const draft = keep(RoomDocs.draftOf(live, freshServerPeerId()));
  const tab = () => {
    const docs = keep(draft.fork(freshPeerId()));
    return { docs, seen: docs.version() };
  };
  const press = <T extends { live: readonly DocChange[]; fork: readonly DocChange[] }>(
    run: (copy: RoomDocs) => T,
  ): T => {
    const result = run(keep(draft.fork(freshServerPeerId())));
    live.importBatch(decodeEnvelope(encodeChanges(result.live)));
    draft.forward();
    draft.importBatch(decodeEnvelope(encodeChanges(result.fork)));
    return result;
  };
  const deliver = ({ docs, seen }: ReturnType<typeof tab>, crossed = false) => {
    if (crossed) docs.importBatch(draft.exportSince(docs.version()));
    draft.importBatch(docs.exportSince(seen));
    docs.importBatch(draft.exportSince(docs.version()));
  };
  const move = (text = "beta") =>
    writeDocument(
      draft,
      join ? [paragraph("a", `alpha ${text}`)] : [paragraph("a", "alpha "), paragraph("b", text)],
      {
        pieces: [["a", "b"]],
      },
    );
  const discard = (id: string) => press((copy) => discardBlocks(copy, [id])).pressed;
  const assertApplied = (id: string, expected: string[]) => {
    expect(paragraphsOf(draft)).toEqual(expected);
    press((copy) => applyBlocks(copy, [id], { liveVersion: live.version() }));
    expect(paragraphsOf(live)).toEqual(expected);
    expect(pending(draft)).toEqual([]);
  };
  return { live, draft, tab, move, deliver, discard, assertApplied, press };
}

const paragraphsOf = (docs: RoomDocs) => readDocument(docs).map((block) => text(docs, block.id));
function typeInto(docs: RoomDocs, id: string, value: string) {
  writeDocument(
    docs,
    readDocument(docs).map((block) => (block.id === id ? paragraph(id, value) : block)),
  );
}

describe("late typing in a discarded change", () => {
  it.each([
    { edited: ["a"], crossed: false, selected: "b", expected: ["alpha left ", "beta"] },
    { edited: ["b"], crossed: false, selected: "a", expected: ["alpha ", "beta right"] },
    { edited: ["b"], crossed: true, selected: "b", expected: ["alpha ", "beta right"] },
    { edited: ["a", "b"], crossed: false, selected: "a", expected: ["alpha left ", "beta right"] },
    { edited: ["b", "a"], crossed: true, selected: "b", expected: ["alpha left ", "beta right"] },
  ])(
    "applies both halves of a split: $edited, crossed $crossed, selected $selected",
    ({ edited, crossed, selected, expected }) => {
      const f = moveFixture();
      f.move();
      const tabs = edited.map(() => f.tab());
      f.discard(selected);
      const edits = { a: "alpha left ", b: "beta right" };
      for (const [i, id] of edited.entries()) {
        const tab = tabs[i];
        typeInto(tab.docs, id, edits[id as keyof typeof edits]);
        f.deliver(tab, crossed);
      }
      expect(changedBlocks(f.draft).map(({ blocks }) => blocks.sort())).toEqual([["a", "b"]]);
      f.assertApplied(selected, expected);
    },
  );

  it.each([
    { edited: ["a"], priorDraft: false, expected: ["alpha beta!"], selected: "a" },
    { edited: ["b"], priorDraft: false, expected: ["alpha ", "beXta"], selected: "b" },
    { edited: ["a", "b"], priorDraft: false, expected: ["alpha beta!", "beXta"], selected: "b" },
    { edited: ["b", "a"], priorDraft: false, expected: ["alpha beta!", "beXta"], selected: "a" },
    { edited: ["b"], priorDraft: true, expected: ["alpha BETA", "BEXTA"], selected: "b" },
  ])(
    "applies a join after late typing: $edited, draft-owned source $priorDraft",
    ({ edited, priorDraft, expected, selected }) => {
      const f = moveFixture(true);
      if (priorDraft) typeInto(f.draft, "b", "BETA");
      const source = f.tab();
      f.move(priorDraft ? "BETA" : "beta");
      const joined = f.tab();
      f.discard("a");
      for (const id of edited) {
        const tab = id === "a" ? joined : source;
        typeInto(tab.docs, id, id === "a" ? "alpha beta!" : priorDraft ? "BEXTA" : "beXta");
        f.deliver(tab);
      }
      f.assertApplied(selected, expected);
    },
  );

  it("keeps a split discarded on a stale resend, then re-splits a redraft when late typing arrives", () => {
    const f = moveFixture();
    f.move();
    const tab = f.tab();
    f.discard("b");
    f.draft.importBatch(tab.docs.exportSince());
    expect(pending(f.draft)).toEqual([]);
    typeInto(f.draft, "a", "alpha beta redraft");
    typeInto(tab.docs, "b", "beta right");
    f.deliver(tab);
    f.assertApplied("b", ["alpha  redraft", "beta right"]);
  });

  it.each(["Undo", "Discard"])("%s of a reopened split preserves the expected text", (next) => {
    const f = moveFixture();
    f.move();
    const tab = f.tab();
    const pressed = f.discard("a");
    typeInto(tab.docs, "b", "beta right");
    f.deliver(tab, true);
    expect(paragraphsOf(f.draft)).toEqual(["alpha ", "beta right"]);

    if (next === "Undo") {
      f.press((copy) => undoPress(copy, pressed));
      f.assertApplied("a", ["alpha ", "beta right"]);
    } else {
      f.discard("b");
      f.deliver({ ...tab, seen: new Map() });
      expect(paragraphsOf(f.draft)).toEqual(["alpha beta"]);
      expect(pending(f.draft)).toEqual([]);
    }
  });

  it("brings back a heading and its text, but leaves another change discarded", () => {
    const { draft, stale } = fixture();
    writeDocument(draft, [
      { ...paragraph("a", "a storm"), node: "heading", attrs: { level: 2 } },
      paragraph("b", "dark cloud"),
    ]);
    const tab = stale();
    const before = tab.version();
    discardBlocks(draft, "all");
    writeDocument(tab, [
      { ...paragraph("a", "a storm ahead"), node: "heading", attrs: { level: 2 } },
      paragraph("b", "dark cloud"),
    ]);
    draft.importBatch(tab.exportSince(before));
    expect(readDocument(draft)).toEqual([
      { ...paragraph("a", "a storm ahead"), node: "heading", attrs: { level: 2 } },
      paragraph("b", "clear sky"),
    ]);
    expect(pending(draft)).toEqual(["a"]);
    apply(draft);
    assert(draft.live);
    expect(readDocument(draft.live)).toEqual(readDocument(draft));
  });
});

it.each([
  ["b", "c"],
  ["c", "b"],
])("merges competing discarded splits sent in order %s then %s", (first, second) => {
  const { live, draft, tab, discard, deliver, press } = moveFixture();
  writeDocument(live, [paragraph("a", "alpha beta gamma")]);
  draft.forward();
  writeDocument(draft, [paragraph("a", "alpha "), paragraph("b", "beta gamma")], {
    pieces: [["a", "b"]],
    random: () => 0.5,
  });
  const b = tab();
  discard("b");
  writeDocument(draft, [paragraph("a", "alpha beta "), paragraph("c", "gamma")], {
    pieces: [["a", "c"]],
    random: () => 0.5,
  });
  const c = tab();
  discard("c");
  typeInto(b.docs, "b", "beta gamma B");
  typeInto(c.docs, "c", "gamma C");
  const tabs = { b, c } as const;
  for (const id of [first, second]) deliver(tabs[id as keyof typeof tabs]);
  press((copy) => applyBlocks(copy, "all", { liveVersion: live.version() }));
  expect(paragraphsOf(live)).toEqual(["alpha ", "beta gamma B", "gamma C"]);
  expect(pending(draft)).toEqual([]);
});

it("does not restore a removal inherited from Live when a draft batch arrives", () => {
  const { live, draft, tab, deliver } = moveFixture(true);
  typeInto(draft, "b", "draft beta");
  const stale = tab();
  writeDocument(live, [paragraph("a", "alpha ")]);
  draft.forward();
  typeInto(stale.docs, "b", "draft beta late");
  deliver(stale);
  expect(paragraphsOf(live)).toEqual(["alpha "]);
  expect(paragraphsOf(draft)).toEqual(["alpha "]);
  expect(pending(draft)).toEqual([]);
});
