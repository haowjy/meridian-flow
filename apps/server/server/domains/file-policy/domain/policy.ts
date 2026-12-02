import type { MountMode } from "@meridian/contracts/address";
import type { AiWriteMode } from "@meridian/contracts/works";
import { matchAncestors } from "./ancestors.js";
import {
  type AgentChain,
  type AiAccess,
  type DraftOwnerRef,
  type FileAccessDenial,
  type FileAccessLevel,
  type FileDecision,
  type FileDestination,
  type FileFacts,
  type FileNode,
  higherLevel,
  lowerLevel,
  type Principal,
  type SkillFacts,
} from "./types.js";

export function placeAccess(facts: FileFacts): AiAccess {
  const access = facts.aiAccessSettings?.[0]?.access ?? "auto-apply";
  return access === "ask" && facts.mount.mode !== "draftable" ? "deny" : access;
}

function destinationAt(
  writeMode: AiWriteMode,
  access: AiAccess,
  mode: MountMode,
  owner: DraftOwnerRef,
): FileDestination {
  const draft = access === "ask" || writeMode === "draft";
  return draft && mode === "draftable"
    ? { kind: "draft", draftId: owner.draftId, ownerHandle: owner.handle }
    : { kind: "live" };
}

export function sourceDestination(
  writeMode: AiWriteMode,
  mode: MountMode,
  owner: DraftOwnerRef,
): FileDestination {
  return destinationAt(writeMode, "auto-apply", mode, owner);
}

export interface NodeGrant {
  node: FileNode;
  level: FileAccessLevel;
}

export function destinationFor(principal: Principal, facts: FileFacts): FileDestination {
  const target = facts.target;
  if (target.kind === "draft") {
    return {
      kind: "draft",
      draftId: target.draftId,
      ownerHandle: facts.draftOwner?.handle ?? null,
    };
  }
  if (target.kind === "restore") return { kind: "live" };
  return principal.agent
    ? destinationAt(
        principal.agent.writeMode,
        placeAccess(facts),
        facts.mount.mode,
        principal.agent.draftOwner,
      )
    : { kind: "live" };
}

export function decide(
  principal: Principal,
  facts: FileFacts,
  grants: readonly NodeGrant[],
): FileDecision {
  return levelAt(principal, facts, grants, destinationFor(principal, facts));
}

type Term = { cap: FileAccessLevel; limit: FileAccessDenial };

export function levelAt(
  principal: Principal,
  facts: FileFacts,
  grants: readonly NodeGrant[],
  at: FileDestination,
): FileDecision {
  const person = personLevel(facts, grants);
  const agent = principal.agent ? agentTerms(principal.agent.chain, facts) : [];
  const terms: Term[] = [{ cap: person, limit: "not_found" }, ...agent];
  if (at.kind === "draft" && facts.draftOwner?.draftId !== at.draftId)
    throw new Error(`File facts lack the draft ${at.draftId}`);
  const deleted = facts.deleted && !(at.kind === "draft" && facts.survivingDraft);
  if (facts.projectDeleted || deleted || (at.kind === "draft" && facts.draftOwner?.purged))
    terms.unshift({ cap: "none", limit: "not_found" });
  const level = terms.reduce<FileAccessLevel>((min, term) => lowerLevel(min, term.cap), "edit");
  return {
    command: person === "edit" && agent.every((term) => term.cap === "edit"),
    level,
    limitedBy: level === "edit" ? null : (terms.find((term) => term.cap === level)?.limit ?? null),
    destination: at,
  };
}

export function personLevel(facts: FileFacts, grants: readonly NodeGrant[]): FileAccessLevel {
  return matchAncestors(facts, grants).reduce<FileAccessLevel>(
    (best, grant) => higherLevel(best, grant.level),
    "none",
  );
}

function agentTerms(chain: AgentChain, facts: FileFacts): Term[] {
  const terms: Term[] =
    facts.mount.mode === "read" ? [{ cap: "read", limit: "uploads_read_only" }] : [];
  for (const link of chain) {
    const ownScratch =
      facts.mount.kind === "scratch" &&
      (link.scratchOwner.scope === "lineage"
        ? facts.ownerRootThreadId === link.scratchOwner.rootThreadId
        : facts.ownerWork?.id === link.scratchOwner.workId);
    const cap = link.permission === "edit" || ownScratch ? "edit" : "read";
    terms.push({ cap, limit: "agent_read_only" });
  }
  if (placeAccess(facts) === "deny") terms.push({ cap: "read", limit: "ai_access_denied" });
  return terms;
}

export function skillLevel(facts: SkillFacts, skill: string): FileAccessLevel {
  const visible =
    facts.load.includes(skill) ||
    facts.invoked.includes(skill) ||
    facts.available.some((entry) => entry.slug === skill && entry.modelInvocable);
  return visible ? "read" : "none";
}
