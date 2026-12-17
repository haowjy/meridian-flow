import type { ControlBody } from "@meridian/contracts/threads";
import { describe, expect, it } from "vitest";
import type { InboxMessage } from "../ports.js";
import { next, prefixRows } from "./next-inbox-work.js";

let seq = 0;
function row(id: string, intent: InboxMessage["intent"], body: InboxMessage["body"]): InboxMessage {
  seq += 1;
  return {
    id,
    threadId: "thread",
    seq,
    intent,
    body,
    provenance: { kind: "writer", actorId: "writer" },
    idempotencyKey: id,
    enqueuedAt: new Date(0).toISOString(),
    deliveredAt: null,
  };
}
const message = (id: string) => row(id, "message", { kind: "text", text: id });
const notice = (id: string) => row(id, "notice", { kind: "text", text: id });
const control = (id: string, body: ControlBody) => row(id, "control", body);
const C = () => control("C", { kind: "compact" });
const A = () => row("A", "control", { kind: "ask_resolved", askId: "ask" });

function describeSelection(selection: ReturnType<typeof next>) {
  switch (selection.kind) {
    case "batch":
      return `batch ${selection.rows.map((entry) => entry.id).join(",")}`;
    case "control":
      return `${selection.kind} ${selection.control.id}`;
    default:
      return selection.kind;
  }
}

describe("next", () => {
  it.each([
    {
      name: "M1",
      pending: () => [message("M1")],
      boundary: "batch M1",
      boundaryChanged: "yield",
      runStart: "batch M1",
    },
    {
      name: "C, M2",
      pending: () => [C(), message("M2")],
      boundary: "batch M2",
      boundaryChanged: "yield",
      runStart: "batch M2",
    },
    {
      name: "C",
      pending: () => [C()],
      boundary: "none",
      boundaryChanged: "none",
      runStart: "control C",
    },
    {
      name: "N",
      pending: () => [notice("N")],
      boundary: "batch N",
      boundaryChanged: "batch N",
      runStart: "none",
    },
  ])(
    "$name → boundary $boundary (changed: $boundaryChanged), run start $runStart",
    ({ name, pending, boundary, boundaryChanged, runStart }) => {
      const rows = pending();
      expect(describeSelection(next(rows, "boundary"))).toBe(boundary);
      expect(describeSelection(next(rows, "boundary", { targetChanged: true }))).toBe(
        boundaryChanged,
      );
      expect(describeSelection(next(rows, "run_start"))).toBe(runStart);
      if (name === "M1") {
        const continuation = A();
        expect(next([...rows, continuation], "run_start")).toMatchObject({
          kind: "control",
          control: { id: "A" },
          rows: [{ id: "M1" }],
        });
        expect(prefixRows([...rows, continuation])).toMatchObject({
          kind: "batch",
          rows: [{ id: "M1" }],
        });
      }
    },
  );
});
