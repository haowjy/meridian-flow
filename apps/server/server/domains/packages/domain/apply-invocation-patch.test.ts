import type {
  ResolvedAgentConfiguration,
  RetainedSkillReference,
} from "@meridian/contracts/agents";
import { describe, expect, it } from "vitest";
import { applyInvocationPatch } from "./apply-invocation-patch.js";

function config(input: Partial<ResolvedAgentConfiguration> = {}): ResolvedAgentConfiguration {
  return {
    model: "base-model",
    skills: { load: [], available: [] },
    namedTargets: [],
    agents: {},
    permission: "edit",
    ...input,
  };
}

const critic = { name: "critic", definitionRevisionId: "critic-rev" };
const noSkills = async () => new Map();
const modelFor = (name: string) => name;

function dummyRef(slug: string): RetainedSkillReference {
  return {
    name: slug,
    packageRevisionId: "pkg",
    path: `skills/${slug}/SKILL.md`,
    contentDigest: `digest-${slug}`,
  };
}

describe("applyInvocationPatch", () => {
  it("adds disallowed tools to the child's own denials and never lifts one", async () => {
    const { configuration: result } = await applyInvocationPatch({
      baseline: config({ "disallowed-tools": ["spawn"], namedTargets: [critic] }),
      patch: { "disallowed-tools": ["write", "spawn"], subagents: [] },
      caller: config(),
      modelFor,
      resolveSkills: noSkills,
    });
    expect(result["disallowed-tools"]).toEqual(["spawn", "write"]);
    expect(result.namedTargets).toEqual([]);
  });

  it("patches each skills list independently without disturbing the other", async () => {
    const proofread = dummyRef("proofread");
    const resolveSkills = async () => new Map([["proofread", proofread]]);
    const baseline = config({
      skills: { load: [dummyRef("load-a")], available: [dummyRef("avail-a")] },
    });
    const caller = config();

    const { configuration: added } = await applyInvocationPatch({
      baseline,
      patch: { skills: { load: ["proofread"] } },
      caller,
      modelFor,
      resolveSkills,
    });
    expect(added.skills.available).toEqual(baseline.skills.available);
    expect(added.skills.load).toHaveLength(1);
    expect(added.skills.load[0]?.path).toBe("skills/proofread/SKILL.md");
    expect(added.skills.load[0]?.packageRevisionId).toBe(proofread.packageRevisionId);

    const { configuration: cleared } = await applyInvocationPatch({
      baseline,
      patch: { skills: { load: [] } },
      caller,
      modelFor,
      resolveSkills,
    });
    expect(cleared.skills.load).toEqual([]);
    expect(cleared.skills.available).toEqual(baseline.skills.available);
  });
});
