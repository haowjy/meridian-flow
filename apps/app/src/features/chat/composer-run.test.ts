import type { Turn } from "@meridian/contracts/protocol";
import { describe, expect, it } from "vitest";
import { replyStreaming } from "./composer-run";

function turn(id: string, role: Turn["role"], status: Turn["status"]): Turn {
  return { id, role, status, blocks: [] } as unknown as Turn;
}

const writer = turn("u", "user", "complete");

describe("replyStreaming: what the composer's Stop acts on", () => {
  it("reports a streaming reply", () => {
    expect(replyStreaming([writer, turn("a", "assistant", "streaming")])).toBe(true);
  });

  it("leaves a compaction to the record: the chat Stop handles it", () => {
    expect(replyStreaming([writer, turn("c", "compaction", "pending")])).toBe(false);
  });
});
