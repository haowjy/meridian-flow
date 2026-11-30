import type { Block, Thread } from "@meridian/contracts/threads";
import { describe, expect, it } from "vitest";
import { MediaResolutionError, type MediaResolverPort } from "../ports/media-resolver.js";
import { bytesMedia } from "./__tests__/media-test-support.js";
import { type MediaModel, mediaUnitKey, projectMediaBlocksForModel } from "./media-context.js";

const MODEL: MediaModel = {
  id: "gpt-5.6-luna",
  wire: "openai",
  inputModalities: ["text", "image"],
  contextWindow: 200_000,
};
const WINDOW = { startMs: 0, lengthSeconds: 3600 };
const unit = (blockId: string) => mediaUnitKey(blockId, 0);

const thread: Pick<Thread, "id" | "projectId" | "userId"> = {
  id: "thread-1",
  projectId: "project-1",
  userId: "user-1",
};

const imageBlock: Block = {
  id: "image-1",
  turnId: "turn-1",
  responseId: null,
  blockType: "media",
  sequence: 0,
  content: {
    type: "media",
    ref: { documentId: "document-1", uri: "scratch://image.png" },
    mediaType: "image/png",
    sizeBytes: 5,
    name: "image.png",
  },
  createdAt: "2026-09-27T12:00:00.000Z",
};

function image(id: string): Block {
  return {
    ...imageBlock,
    id,
    content: {
      type: "media",
      ref: { documentId: `document-${id}`, uri: `scratch://${id}.png` },
      mediaType: "image/png",
      sizeBytes: 5,
      name: `${id}.png`,
    },
  };
}

function assets(sizes: ReadonlyMap<string, number>): MediaResolverPort {
  return {
    async resolve(_context, { ref: identity }) {
      const sizeBytes = sizes.get(identity.documentId);
      if (sizeBytes === undefined) return null;
      return bytesMedia({ data: identity.uri, sizeBytes });
    },
  };
}

function imageIds(blocks: readonly Block[]) {
  return blocks.map((block) => block.id);
}

describe("projectMediaBlocksForModel", () => {
  it("sends every viewable image whatever its size, and re-admits evicted candidates", async () => {
    const mib = 1024 * 1024;
    const kept = image("kept");
    const candidate = image("candidate");
    const late = image("late");
    const projection = await projectMediaBlocksForModel({
      thread,
      blocks: [kept, candidate, late],
      inclusions: new Map([
        [unit(kept.id), true],
        [unit(candidate.id), false],
      ]),
      model: MODEL,
      window: WINDOW,
      media: assets(
        new Map([
          [`document-${kept.id}`, 40 * mib],
          [`document-${candidate.id}`, 30 * mib],
          [`document-${late.id}`, 50 * mib],
        ]),
      ),
      mode: {
        kind: "compaction",
        candidates: new Set([unit(candidate.id)]),
        decidingTurnId: "turn-c",
      },
    });

    expect(imageIds(projection.blocks)).toEqual(["kept", "candidate", "late"]);
    expect(projection.breaks).toEqual([]);
  });

  it("skips a transient candidate failure without deciding or failing", async () => {
    const candidate = image("candidate");
    let attempts = 0;
    const projection = await projectMediaBlocksForModel({
      thread,
      blocks: [candidate],
      inclusions: new Map([[unit(candidate.id), false]]),
      model: MODEL,
      window: WINDOW,
      media: {
        async resolve() {
          attempts++;
          throw new MediaResolutionError("object store timed out");
        },
      },
      mode: {
        kind: "compaction",
        candidates: new Set([unit(candidate.id)]),
        decidingTurnId: "turn-c",
      },
    });

    expect(projection.blocks).toEqual([]);
    expect(attempts).toBe(1);
    expect(projection.decisions).toEqual([]);
    expect(projection.breaks).toEqual([]);
  });

  it("stops candidate resolution when the signal aborts", async () => {
    const first = image("first");
    const second = image("second");
    const controller = new AbortController();
    let attempts = 0;

    await expect(
      projectMediaBlocksForModel({
        thread,
        blocks: [first, second],
        inclusions: new Map([
          [unit(first.id), false],
          [unit(second.id), false],
        ]),
        model: MODEL,
        window: WINDOW,
        media: {
          async resolve() {
            attempts++;
            controller.abort();
            throw new MediaResolutionError("object store timed out");
          },
        },
        mode: {
          kind: "compaction",
          candidates: new Set([unit(first.id), unit(second.id)]),
          decidingTurnId: "turn-c",
        },
        signal: controller.signal,
      }),
    ).rejects.toThrow();

    expect(attempts).toBe(1);
  });
});
