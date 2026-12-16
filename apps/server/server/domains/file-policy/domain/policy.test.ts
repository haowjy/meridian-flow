import { mountMode } from "@meridian/contracts/address";
import { describe, expect, it } from "vitest";
import { decide, type NodeGrant, skillLevel } from "./policy.js";
import type {
  AgentLink,
  FileDraftOwnerFacts,
  FileFacts,
  FileMount,
  FileWorkFacts,
  Principal,
  SkillFacts,
} from "./types.js";

const OWNER = "owner";
const PROJECT = "project";
const work = (id: string, over: Partial<FileWorkFacts> = {}): FileWorkFacts => ({
  id,
  handle: id,
  isNoWork: false,
  archived: false,
  deleted: false,
  ...over,
});

const draftOf = (workId: string) => `draft${workId}`;
const ownerFacts = (facts: FileWorkFacts): FileDraftOwnerFacts => ({
  draftId: draftOf(facts.id),
  owner: { kind: "work", workId: facts.id },
  handle: facts.handle,
  isNoWork: facts.isNoWork,
  archived: facts.archived,
  deleted: facts.deleted,
  purged: false,
  frozen: false,
});

function file(
  kind: FileMount["kind"],
  ownerWork: FileWorkFacts | null = null,
  over: Partial<FileFacts> = {},
): FileFacts {
  return {
    target: { kind: "document", documentId: "doc" },
    owner: { kind: "project", projectId: PROJECT },
    projectDeleted: false,
    ownerWork,
    deleted: false,
    mount: { kind, mode: kind === "space" ? "draftable" : kind === "uploads" ? "read" : "edit" },
    self: { kind: "document", id: "doc" },
    ancestors: [{ kind: "project", id: PROJECT }],
    ...over,
  };
}

const ownerGrants: NodeGrant[] = [{ node: { kind: "project", id: PROJECT }, level: "edit" }];
const link = (permission: "read" | "edit", workId: string): AgentLink => ({
  threadId: `t-${permission}-${workId}`,
  permission,
});
const person: Principal = { accountId: OWNER };
const agent = (...chain: AgentLink[]) =>
  ({
    accountId: OWNER,
    agent: {
      projectId: PROJECT,
      chain,
      draftOwner: { owner: { kind: "work", workId: "a" }, draftId: draftOf("a"), handle: null },
      writeMode: "direct",
    },
  }) satisfies Principal;

describe("file policy", () => {
  const A = work("a");
  const X = work("x");
  const archived = work("old", { archived: true });

  // biome-ignore format: one row per case
  const table: [string, Principal, FileFacts, string, string | null][] = [
    ["a stranger gets nothing", { accountId: "stranger" }, file("space"), "none", "not_found"],
    ["a deleted document is gone", person, file("space", null, { deleted: true }), "none", "not_found"],
    ["a deleted project is gone", person, file("space", null, { projectDeleted: true }), "none", "not_found"],
    ["a surviving draft stays writable", person, file("space", null, { deleted: true, survivingDraft: true, target: { kind: "draft", documentId: "doc", draftId: draftOf("a") }, draftOwner: ownerFacts(A) }), "edit", null],
    ["a surviving draft opens nothing live", person, file("space", null, { deleted: true, survivingDraft: true, draftOwner: ownerFacts(A) }), "none", "not_found"],
    ["a surviving draft of a deleted project is gone", person, file("space", null, { deleted: true, survivingDraft: true, projectDeleted: true, target: { kind: "draft", documentId: "doc", draftId: draftOf("a") }, draftOwner: ownerFacts(A) }), "none", "not_found"],
    ["a deleted Work's scratch keeps arrived writes", person, file("scratch", work("d", { deleted: true })), "edit", null],
    ["an archived Work's scratch keeps arrived writes", person, file("scratch", archived), "edit", null],
    ["an archived Work's chat still edits manuscript", agent(link("edit", "old")), file("space"), "edit", null],
    ["an archived Work's scratch still checks an agent's grant", agent(link("read", "a")), file("scratch", archived), "read", "agent_read_only"],
    ["the person reads uploads", person, file("uploads", A), "read", "uploads_read_only"],
    ["an edit agent reads uploads", agent(link("edit", "a")), file("uploads", A), "read", "uploads_read_only"],
    ["a read agent cannot edit its Work's scratch", agent(link("read", "a")), file("scratch", A), "read", "agent_read_only"],
    ["a read agent reads another Work's scratch", agent(link("read", "a")), file("scratch", X), "read", "agent_read_only"],
    ["a read agent cannot edit its lineage's scratch", agent(link("read", "no-work")), file("scratch", null, { ownerRootThreadId: "root" }), "read", "agent_read_only"],
    ["an edit child under a read parent reads manuscript", agent(link("edit", "a"), link("read", "a")), file("space"), "read", "agent_read_only"],
    ["an edit child under a read parent cannot edit their shared Work's scratch", agent(link("edit", "a"), link("read", "a")), file("scratch", A), "read", "agent_read_only"],
    ["a child in X under a read parent in A reads X's scratch", agent(link("edit", "x"), link("read", "a")), file("scratch", X), "read", "agent_read_only"],
    ["a read child under an edit parent reads manuscript", agent(link("read", "a"), link("edit", "a")), file("space"), "read", "agent_read_only"],
  ];

  it.each(table)("%s", (_case, principal, facts, level, limitedBy) => {
    const result = decide(
      principal,
      facts,
      ownerGrants.filter(() => principal.accountId === OWNER),
    );
    expect([result.level, result.limitedBy]).toEqual([level, limitedBy]);
  });

  it.each([
    [".mars/agents/muse.md", "live"],
    [".marsx/agents/muse.md", "draft"],
    ["manuscript/.mars/muse.md", "draft"],
    ["manuscript/notes.md", "draft"],
  ])("routes %s to %s in Draft mode", (path, destination) => {
    const editing = agent(link("edit", A.id));
    const principal: Principal = { ...editing, agent: { ...editing.agent, writeMode: "draft" } };
    const mount = { kind: "space" as const };
    const facts = file("space", null, {
      mount: { ...mount, mode: mountMode({ mount, path }) },
      draftOwner: ownerFacts(A),
    });
    expect(decide(principal, facts, ownerGrants)).toMatchObject({
      level: "edit",
      destination: { kind: destination },
    });
  });

  it("routes drafted sources to the agent's Work draft even when its Work archives", () => {
    const drafting = (draftWork: FileWorkFacts): [Principal, FileFacts] => [
      {
        accountId: OWNER,
        agent: {
          projectId: PROJECT,
          chain: [link("edit", draftWork.id)],
          draftOwner: {
            owner: { kind: "work", workId: draftWork.id },
            draftId: draftOf(draftWork.id),
            handle: draftWork.handle,
          },
          writeMode: "draft",
        },
      },
      file("space", null, { draftOwner: ownerFacts(draftWork) }),
    ];
    const live = decide(...drafting(A), ownerGrants);
    expect(live.destination).toEqual({
      kind: "draft",
      draftId: draftOf("a"),
      ownerHandle: "a",
    });
    expect(live.level).toBe("edit");
    const frozen = decide(...drafting(archived), ownerGrants);
    expect([frozen.level, frozen.limitedBy]).toEqual(["edit", null]);
    const [principal] = drafting(archived);
    expect(decide(principal, file("scratch", A), ownerGrants).destination).toEqual({
      kind: "live",
    });
  });
});

describe("skill rule", () => {
  const facts: SkillFacts = {
    load: ["preloaded-hidden"],
    available: [
      { slug: "story-review", modelInvocable: true },
      { slug: "hidden", modelInvocable: false },
      { slug: "preloaded-hidden", modelInvocable: false },
    ],
    invoked: ["user-invoked"],
  };

  // biome-ignore format: one row per case
  const table: [string, string, string][] = [
    ["a model-invocable available skill is readable", "story-review", "read"],
    ["an available skill the model can't invoke is not found", "hidden", "none"],
    ["the same skill preloaded is readable", "preloaded-hidden", "read"],
    ["a skill the user invoked is readable", "user-invoked", "read"],
    ["an unbound skill is not found", "elsewhere", "none"],
  ];

  it.each(table)("%s", (_case, skill, level) => {
    expect(skillLevel(facts, skill)).toBe(level);
  });
});
