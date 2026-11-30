import { type ContextUriScheme, isDraftedScheme } from "@meridian/contracts/context-uri";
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

const SOURCE_AGENT_LIMITS: Readonly<
  Partial<Record<ContextUriScheme, { cap: FileAccessLevel; limit: "uploads_read_only" }>>
> = {
  uploads: { cap: "read", limit: "uploads_read_only" },
};

export function isDrafted(scheme: ContextUriScheme): boolean {
  return isDraftedScheme(scheme);
}

const FIXED_AI_ACCESS: Readonly<Partial<Record<ContextUriScheme, AiAccess>>> = {};

export function placeAccess(facts: FileFacts): AiAccess {
  const access =
    facts.aiAccessSettings?.[0]?.access ?? FIXED_AI_ACCESS[facts.contentScheme] ?? "auto-apply";
  return access === "ask" && !isDrafted(facts.contentScheme) ? "deny" : access;
}

function destinationAt(
  writeMode: AiWriteMode,
  access: AiAccess,
  scheme: ContextUriScheme,
  owner: DraftOwnerRef,
): FileDestination {
  const draft = access === "ask" || writeMode === "draft";
  return draft && isDrafted(scheme)
    ? { kind: "draft", draftId: owner.draftId, ownerHandle: owner.handle }
    : { kind: "live" };
}

export function sourceDestination(
  writeMode: AiWriteMode,
  scheme: ContextUriScheme,
  owner: DraftOwnerRef,
): FileDestination {
  return destinationAt(writeMode, FIXED_AI_ACCESS[scheme] ?? "auto-apply", scheme, owner);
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
        facts.contentScheme,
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
  const deleted =
    (facts.deleted || (facts.sourceHidden && facts.contentScheme === "uploads")) &&
    !(at.kind === "draft" && facts.survivingDraft);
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
  const sourceLimit = SOURCE_AGENT_LIMITS[facts.contentScheme];
  const terms: Term[] = sourceLimit ? [sourceLimit] : [];
  for (const link of chain) {
    const ownScratch =
      facts.contentScheme === "scratch" &&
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
