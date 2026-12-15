import type { Turn } from "@meridian/contracts/protocol";
import { describe, expect, it } from "vitest";
import { composerRun } from "./composer-run";

function turn(id: string, role: Turn["role"], status: Turn["status"]): Turn {
  return { id, role, status, blocks: [] } as unknown as Turn;
}

const writer = turn("u", "user", "complete");

describe("composerRun: what the composer's Stop acts on", () => {
  it("reports a streaming reply", () => {
    expect(composerRun([writer, turn("a", "assistant", "streaming")])).toEqual({ kind: "reply" });
  });

  it("leaves a compaction to the record: the chat Stop handles it", () => {
    expect(composerRun([writer, turn("c", "compaction", "pending")])).toBeNull();
  });
});
