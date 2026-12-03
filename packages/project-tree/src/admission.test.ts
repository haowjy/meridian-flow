import { LoroDoc } from "loro-crdt";
import { describe, expect, it } from "vitest";
import { admit as admitTo, type Connection } from "./admission.js";
import { LIVE, lastSettlements, ROOT, replayView, type TreeRecord, TreeWriter } from "./index.js";

const ME = "user:me";
const connection: Connection = {
  drafts: new Set(["my-work"]),
};

function server() {
  const doc = new LoroDoc();
  doc.setPeerId(7);
  const w = new TreeWriter(doc);
  const arc = w.create(LIVE, "system", {
    kind: "folder",
    name: "Arc",
    parent: ROOT,
    node: "arc",
  }).node;
  w.create(LIVE, "system", {
    kind: "document",
    filetype: "markdown",
    name: "Ch1",
    parent: arc,
    node: "ch1",
  });
  w.create(LIVE, "system", {
    kind: "document",
    filetype: "markdown",
    name: "Guide",
    parent: ROOT,
    node: "guide",
  });
  return doc;
}

function admit(doc: LoroDoc, update: Uint8Array, conn: Connection) {
  return admitTo(new TreeWriter(doc), update, conn);
}

function client(doc: LoroDoc, change: (copy: LoroDoc) => void, peer = 5000) {
  const copy = new LoroDoc();
  copy.setPeerId(peer);
  copy.import(doc.export({ mode: "update" }));
  const before = copy.oplogVersion();
  change(copy);
  copy.commit();
  return { copy, update: copy.export({ mode: "update", from: before }) };
}

function append(doc: LoroDoc, ...values: unknown[]) {
  const ops = doc.getList("ops");
  for (const value of values) ops.push(JSON.parse(JSON.stringify(value)));
  doc.commit();
}

const rid = () => `r${Math.random().toString(36).slice(2)}`;
const record = (over: Record<string, unknown> = {}): TreeRecord =>
  ({
    id: rid(),
    actor: ME,
    draft: null,
    type: "create",
    node: rid(),
    kind: "document",
    filetype: "markdown",
    name: "New",
    parent: "arc",
    rank: "a5",
    ...over,
  }) as unknown as TreeRecord;
const push =
  (...ops: unknown[]) =>
  (copy: LoroDoc) =>
    append(copy, ...ops);

describe("what admission takes as sent", () => {
  it("a record nobody can read, a forged actor, a root named as a node, a create into a document", () => {
    const doc = server();
    const before = doc.getList("ops").length;
    const { update } = client(
      doc,
      push(
        { not: "a record" },
        record({ actor: "user:someone-else" }),
        record({ type: "rename", node: ROOT, name: "x", fromName: "" }),
        record({ parent: "ch1" }),
      ),
    );
    const admitted = admit(doc, update, connection);
    expect(admitted.dropped).toEqual([]);
    expect(doc.getList("ops").length).toBe(before + 4);
    expect(replayView(doc, LIVE).skipped.map((skip) => skip.reason)).toContain("unreadable");
  });
});

describe("records into a purged draft are stamped dropped", () => {
  const dropped = (doc: LoroDoc) =>
    [...lastSettlements(doc)].filter(([, settle]) => settle.to === "dropped").map(([id]) => id);

  it("a create whose draft was purged, with its reason; one in a kept draft or live stands", () => {
    const doc = server();
    const closed = record({ draft: "gone-work" });
    const open = record({ draft: "my-work" });
    const live = record({});
    const { update } = client(doc, push(closed, open, live));
    const admitted = admit(doc, update, connection);
    expect(admitted.dropped).toEqual([closed.id]);
    expect(dropped(doc)).toEqual([closed.id]);
    expect([...lastSettlements(doc).values()][0]?.reason).toBe("Draft was purged");
    expect(replayView(doc, LIVE).nodes.has((live as { node: string }).node)).toBe(true);
  });
});
