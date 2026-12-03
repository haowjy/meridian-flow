import { describe, expect, it } from "vitest";

import { contextRouteTargetFromUri } from "@/lib/context-route";

const WORK_ID = "123e4567-e89b-12d3-a456-426614174000";
const NO_WORK = { id: "no-work", handle: null };
const ACTIVE_WORK = { id: WORK_ID, handle: "w1" };

describe("contextRouteTargetFromUri", () => {
  it("degrades when an explicit work authority does not belong to the active work", () => {
    expect(
      contextRouteTargetFromUri(
        ".meridian/works/w2/scratch/notes/beat.md",
        ACTIVE_WORK,
        [ACTIVE_WORK],
        NO_WORK.id,
      ),
    ).toBeNull();
  });

  it("maps a chat's Scratch to its lineage, however the URI is spelled", () => {
    const lineages = {
      own: "root-c12",
      idForRef: (ref: string) => ({ c12: "root-c12", c40: "root-c40" })[ref] ?? null,
    };
    const route = (uri: string, active: { id: string; handle: string | null } = NO_WORK) =>
      contextRouteTargetFromUri(uri, active, [ACTIVE_WORK], NO_WORK.id, lineages);
    expect(route(".meridian/scratch/probe-cycle-3.mdx")).toEqual({
      scheme: "scratch",
      path: "/probe-cycle-3.mdx",
      workId: null,
      rootThreadId: "root-c12",
    });
    expect(
      contextRouteTargetFromUri(
        ".meridian/scratch/probe-cycle-3.mdx",
        NO_WORK,
        [ACTIVE_WORK],
        NO_WORK.id,
      ),
    ).toBeNull();
    for (const active of [NO_WORK, ACTIVE_WORK])
      expect(route(".meridian/chats/c40/scratch/duel/beats.md", active)).toMatchObject({
        workId: null,
        rootThreadId: "root-c40",
      });
    expect(route(".meridian/chats/c99/scratch/x.md")).toBeNull();
    expect(route(".meridian/scratch/x.md", ACTIVE_WORK)).toEqual({
      scheme: "scratch",
      path: "/x.md",
      workId: WORK_ID,
    });
  });

  it("resolves an explicit same-project authority from the supplied Work catalog", () => {
    expect(
      contextRouteTargetFromUri(
        ".meridian/works/w2/scratch/reference.pdf",
        ACTIVE_WORK,
        [ACTIVE_WORK, { id: "work-2", handle: "w2" }],
        NO_WORK.id,
      ),
    ).toEqual({ scheme: "scratch", path: "/reference.pdf", workId: "work-2" });
  });
});
