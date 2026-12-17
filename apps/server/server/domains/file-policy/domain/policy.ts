import type { MountMode } from "@meridian/contracts/address";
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

export function placeAccess(facts: FileFacts, canDraft = true): AiAccess {
  const access = facts.aiAccessSettings?.[0]?.access ?? "auto-apply";
  return access === "ask" && (facts.mount.mode !== "draftable" || !canDraft) ? "deny" : access;
}

export function agentCanDraft(agent: NonNullable<Principal["agent"]>): boolean {
  return agent.writeTarget !== null || agent.askDraft != null || agent.workCanHoldDraft === true;
}

export function agentDraftForAsk(agent: NonNullable<Principal["agent"]>): DraftOwnerRef | null {
  return agent.writeTarget ?? agent.askDraft ?? null;
}

function destinationAt(
  access: AiAccess,
  mode: MountMode,
  writeTarget: DraftOwnerRef | null,
  askDraft: DraftOwnerRef | null,
): FileDestination {
  if (mode !== "draftable") return { kind: "live" };
  const owner = access === "ask" ? (writeTarget ?? askDraft) : writeTarget;
  return owner
    ? { kind: "draft", draftId: owner.draftId, ownerHandle: owner.handle }
    : { kind: "live" };
}

export function sourceDestination(
  mode: MountMode,
  writeTarget: DraftOwnerRef | null,
): FileDestination {
  return destinationAt("auto-apply", mode, writeTarget, null);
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
        placeAccess(facts, agentCanDraft(principal.agent)),
        facts.mount.mode,
        principal.agent.writeTarget,
        principal.agent.askDraft ?? null,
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
  const agent = principal.agent
    ? agentTerms(principal.agent.chain, facts, agentCanDraft(principal.agent))
    : [];
  const terms: Term[] = [{ cap: person, limit: "not_found" }];
  if (facts.mount.mode === "read")
    terms.push({
      cap: "read",
      limit: facts.mount.kind === "uploads" ? "uploads_read_only" : "mount_read_only",
    });
  terms.push(...agent);
  if (at.kind === "draft" && facts.draftOwner?.draftId !== at.draftId)
    throw new Error(`File facts lack the draft ${at.draftId}`);
  const deleted = facts.deleted && !(at.kind === "draft" && facts.survivingDraft);
  if (facts.projectDeleted || deleted || (at.kind === "draft" && facts.draftOwner?.purged))
    terms.unshift({ cap: "none", limit: "not_found" });
  const level = terms.reduce<FileAccessLevel>((min, term) => lowerLevel(min, term.cap), "edit");
  return {
    command:
      person === "edit" &&
      facts.mount.mode !== "read" &&
      agent.every((term) => term.cap === "edit"),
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

function agentTerms(chain: AgentChain, facts: FileFacts, canDraft: boolean): Term[] {
  const terms: Term[] = [];
  for (const link of chain) {
    terms.push({ cap: link.permission, limit: "agent_read_only" });
  }
  if (placeAccess(facts, canDraft) === "deny")
    terms.push({ cap: "read", limit: "ai_access_denied" });
  return terms;
}

export function skillLevel(facts: SkillFacts, skill: string): FileAccessLevel {
  const visible =
    facts.load.includes(skill) ||
    facts.invoked.includes(skill) ||
    facts.available.some((entry) => entry.slug === skill && entry.modelInvocable);
  return visible ? "read" : "none";
}
