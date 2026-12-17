import type {
  InvocationPatch,
  ResolvedAgentConfiguration,
  RetainedSkillReference,
} from "@meridian/contracts/agents";
import { describe, expect, it } from "vitest";
import { resolveInvocationConfiguration } from "./apply-invocation-patch.js";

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

function dummyRef(slug: string): RetainedSkillReference {
  return {
    name: slug,
    packageRevisionId: "pkg",
    path: `skills/${slug}/SKILL.md`,
    contentDigest: `digest-${slug}`,
  };
}

function invoke(
  caller: ResolvedAgentConfiguration,
  patch: InvocationPatch,
  resolveSkills: Parameters<typeof resolveInvocationConfiguration>[0]["resolveSkills"] = noSkills,
) {
  return resolveInvocationConfiguration({
    revision: null,
    names: {},
    caller,
    patch,
    resolveSkills,
    models: { modelFor: () => caller.model, modelUnavailable: () => [] },
  });
}

describe("resolveInvocationConfiguration", () => {
  it("adds disallowed tools to the child's own denials and never lifts one", async () => {
    const result = await invoke(config({ "disallowed-tools": ["spawn"], namedTargets: [critic] }), {
      "disallowed-tools": ["write", "spawn"],
      subagents: [],
    });
    expect(result?.configuration["disallowed-tools"]).toEqual(["spawn", "edit_documents"]);
    expect(result?.configuration.namedTargets).toEqual([]);
  });

  it("patches each skills list independently without disturbing the other", async () => {
    const proofread = dummyRef("proofread");
    const resolveSkills = async () => new Map([["proofread", proofread]]);
    const baseline = config({
      skills: { load: [dummyRef("load-a")], available: [dummyRef("avail-a")] },
    });

    const added = await invoke(baseline, { skills: { load: ["proofread"] } }, resolveSkills);
    expect(added?.configuration.skills.available).toEqual(baseline.skills.available);
    expect(added?.configuration.skills.load).toHaveLength(1);
    expect(added?.configuration.skills.load[0]?.path).toBe("skills/proofread/SKILL.md");
    expect(added?.configuration.skills.load[0]?.packageRevisionId).toBe(
      proofread.packageRevisionId,
    );

    const cleared = await invoke(baseline, { skills: { load: [] } }, resolveSkills);
    expect(cleared?.configuration.skills.load).toEqual([]);
    expect(cleared?.configuration.skills.available).toEqual(baseline.skills.available);
  });
});
