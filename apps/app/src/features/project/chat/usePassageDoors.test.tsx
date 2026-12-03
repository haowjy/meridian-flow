import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dismissPassageNotice, usePassageNotice } from "@/core/editor/passage-notice-store";
import { withReactRoot } from "@/test-support/react-dom-harness";
import { type PassageDoors, usePassageDoors } from "./usePassageDoors";

const navigateToPassage = vi.fn();

vi.mock("@/core/editor/passage-navigation", () => ({
  navigateToPassage: (...args: unknown[]) => navigateToPassage(...(args as [])),
}));

const OPEN = () => Promise.resolve({ kind: "committed" as const, documentId: "doc-2" });
const ANCHOR = { blockId: "paragraph-1", term: "elara" };

async function withDoors(
  run: (open: PassageDoors, noticeFor: () => boolean) => Promise<void>,
): Promise<void> {
  let open: PassageDoors | null = null;
  let showing = false;
  function Doors() {
    open = usePassageDoors("project-1", null);
    showing = usePassageNotice("doc-2");
    return null;
  }
  await withReactRoot(<Doors />, async () => {
    if (!open) throw new Error("hook never mounted");
    await run(open, () => showing);
  });
}

beforeEach(() => {
  dismissPassageNotice();
  navigateToPassage.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("passage doors", () => {
  it("lets a newer intent retire a passage still resolving", async () => {
    let finish: (value: { kind: string }) => void = () => {};
    navigateToPassage.mockImplementation(
      () => new Promise((resolve) => (finish = resolve as typeof finish)),
    );

    await withDoors(async (open, noticeFor) => {
      open.land(ANCHOR, "doc-2", OPEN);
      expect(navigateToPassage).toHaveBeenCalledTimes(1);

      open.retire();
      await act(async () => {
        finish({ kind: "stale" });
      });

      expect(noticeFor()).toBe(false);
    });
  });

  it("raises the notice when the latest door's passage is gone", async () => {
    navigateToPassage.mockResolvedValue({ kind: "stale" });

    await withDoors(async (open, noticeFor) => {
      await act(async () => open.land(ANCHOR, "doc-2", OPEN));

      expect(noticeFor()).toBe(true);
    });
  });
});
