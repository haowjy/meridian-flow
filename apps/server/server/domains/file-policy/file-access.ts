import type { DraftId } from "@meridian/contracts";
import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import type { DocumentId, ProjectId, ThreadId, UserId, WorkId } from "@meridian/contracts/runtime";
import { requireWriteKeys } from "../../shared/drizzle-transaction.js";
import type { TreeView } from "../tree/index.js";
import {
  agentCanDraft,
  agentDraftForAsk,
  decide,
  destinationFor,
  levelAt,
  personLevel,
  placeAccess,
} from "./domain/policy.js";
import {
  type AgentChain,
  atLeast,
  type FileAccessDenied,
  type FileDecision,
  type FileDestination,
  type FileFacts,
  type FileGrant,
  type FileNeed,
  type FileTarget,
  type Principal,
} from "./domain/types.js";
import type { FileFactsPort } from "./ports/file-facts.js";
import type { FileGrantsPort } from "./ports/file-grants.js";

interface FileAccessDeps {
  facts: FileFactsPort;
  grants: FileGrantsPort;
  readAgentChain(threadId: ThreadId): Promise<AgentChain>;
  ensureAskDraft?(input: {
    projectId: ProjectId;
    workId: WorkId;
    userId: UserId;
  }): Promise<DraftId | null>;
}

export interface FileAccess {
  destinationAvailability(
    target: FileTarget,
    destination: FileDestination,
  ): Promise<{ closed: ClosedOwnerWhy | null }>;
  authorize<N extends FileNeed>(
    principal: Principal,
    target: FileTarget,
    need: N,
  ): Promise<FileGrant<N> | FileAccessDenied>;
  authorizeAt<N extends FileNeed = "edit">(
    principal: Principal,
    target: FileTarget,
    destination: FileDestination,
    need?: N,
  ): Promise<FileGrant<N> | FileAccessDenied>;
  confirmEdit(grants: readonly FileGrant<"edit" | "command">[]): Promise<FileAccessDenied[]>;
  listAccess(
    principal: Principal,
    documentIds: readonly DocumentId[],
    options?: {
      draftViews?: ReadonlyMap<DocumentId, TreeView>;
      destination?: FileDestination;
    },
  ): Promise<Map<DocumentId, FileDecision>>;
  historyAccess(
    principal: Principal,
    documentId: DocumentId,
  ): Promise<"available" | "deleted" | null>;
}

export function createFileAccess(deps: FileAccessDeps): FileAccess {
  async function decision(principal: Principal, facts: FileFacts): Promise<FileDecision> {
    return decide(principal, facts, await deps.grants.forPerson(principal.accountId)(facts));
  }

  return {
    async destinationAvailability(target, destination) {
      const facts = await deps.facts.load({
        target,
        ...(destination.kind === "draft" ? { draftOwner: destination.draftId } : {}),
      });
      if (!facts) return { closed: null };
      const work = destination.kind === "draft" ? facts.draftOwner : facts.ownerWork;
      if (work?.deleted) return { closed: "work_deleted" };
      if (work?.archived) return { closed: "work_archived" };
      return { closed: null };
    },
    async authorize(principal, target, need) {
      const facts = await loadFor(principal, target);
      if (!facts) return notFound(target);
      const result = await decision(principal, facts);
      if (!allows(result, need)) return denied(facts, result);
      if (
        need !== "read" &&
        result.destination.kind === "live" &&
        principal.agent?.askWork &&
        placeAccess(facts, agentCanDraft(principal.agent)) === "ask"
      ) {
        const lazyDraftId = await deps.ensureAskDraft?.({
          projectId: principal.agent.projectId,
          workId: principal.agent.askWork.workId,
          userId: principal.accountId,
        });
        if (!lazyDraftId) {
          return denied(facts, { ...result, level: "read", limitedBy: "ai_access_denied" });
        }
        const destination: FileDestination = {
          kind: "draft",
          draftId: lazyDraftId,
          ownerHandle: principal.agent.askWork.handle,
        };
        const draftFacts = await deps.facts.load({
          target,
          accountId: principal.accountId,
          draftOwner: lazyDraftId,
        });
        if (!draftFacts || !atDestination(draftFacts, destination)) return notFound(target);
        const draftGrants = await deps.grants.forPerson(principal.accountId)(draftFacts);
        const draftResult = levelAt(principal, draftFacts, draftGrants, destination);
        if (!allows(draftResult, need)) return denied(draftFacts, draftResult);
        return mint(principal, draftFacts, draftResult, need);
      }
      return mint(principal, facts, result, need);
    },

    async authorizeAt(principal, target, destination, need) {
      const facts = await deps.facts.load({
        target,
        accountId: principal.accountId,
        ...(destination.kind === "draft" ? { draftOwner: destination.draftId } : {}),
      });
      if (!facts || !atDestination(facts, destination)) return notFound(target);
      const grants = await deps.grants.forPerson(principal.accountId)(facts);
      const result = levelAt(principal, facts, grants, destination);
      const asked: FileNeed = need ?? "edit";
      if (!allows(result, asked)) return denied(facts, result);
      return mint(principal, facts, result, asked);
    },

    async confirmEdit(grants) {
      for (const { facts } of grants) {
        if (facts.target.through && facts.owner.kind === "project")
          requireWriteKeys({ projects: [facts.target.through.spaceId, facts.owner.projectId] });
      }
      const fresh = await Promise.all(
        grants.map(({ facts, destination, principal }) =>
          deps.facts.load({
            target: facts.target,
            accountId: principal.accountId,
            ...(destination.kind === "draft" ? { draftOwner: destination.draftId } : {}),
          }),
        ),
      );
      const chains = new Map<ThreadId, Promise<AgentChain>>();
      const freshChain = (threadId: ThreadId) => {
        let chain = chains.get(threadId);
        if (!chain) {
          chain = deps.readAgentChain(threadId);
          chains.set(threadId, chain);
        }
        return chain;
      };
      const grantsFor = new Map<Principal["accountId"], ReturnType<FileGrantsPort["forPerson"]>>();
      const refused: FileAccessDenied[] = [];
      for (const [index, grant] of grants.entries()) {
        const facts = fresh[index];
        if (
          !facts ||
          facts.mountNodeId !== grant.facts.mountNodeId ||
          !atDestination(facts, grant.destination)
        ) {
          refused.push(notFound(grant.facts.target));
          continue;
        }
        const principal = await refreshPrincipal(grant.principal, freshChain);
        let readGrants = grantsFor.get(principal.accountId);
        if (!readGrants) {
          readGrants = deps.grants.forPerson(principal.accountId);
          grantsFor.set(principal.accountId, readGrants);
        }
        const personGrants = await readGrants(facts);
        const at = levelAt(principal, facts, personGrants, grant.destination);
        if (!allows(at, grant.need)) refused.push(denied(facts, at));
      }
      return refused;
    },

    async historyAccess(principal, documentId) {
      const facts = await deps.facts.load({ target: { kind: "document", documentId } });
      if (!facts || facts.projectDeleted) return null;
      const grants = await deps.grants.forPerson(principal.accountId)(facts);
      if (!atLeast(personLevel(facts, grants), "read")) return null;
      return facts.deleted || facts.sourceHidden ? "deleted" : "available";
    },

    async listAccess(principal, documentIds, options) {
      const at = options?.destination;
      const facts = at
        ? await deps.facts.loadList(
            documentIds,
            at.kind === "draft" ? at.draftId : undefined,
            options.draftViews,
          )
        : await loadListFor(principal, documentIds, options?.draftViews);
      const out = new Map<DocumentId, FileDecision>();
      const readGrants = deps.grants.forPerson(principal.accountId);
      for (const [documentId, fact] of facts) {
        if (at && !atDestination(fact, at)) continue;
        const grants = await readGrants(fact);
        const result = at ? levelAt(principal, fact, grants, at) : decide(principal, fact, grants);
        if (atLeast(result.level, "read")) out.set(documentId, result);
      }
      return out;
    },
  };

  async function loadFor(principal: Principal, target: FileTarget): Promise<FileFacts | null> {
    const agent = principal.agent;
    const request = { target, accountId: principal.accountId };
    if (!agent || target.kind === "draft" || target.kind === "restore")
      return deps.facts.load(request);
    if (agent.writeTarget)
      return deps.facts.load({ ...request, draftOwner: agent.writeTarget.draftId });
    const askOwner = agentDraftForAsk(agent);
    if (!askOwner) return deps.facts.load(request);
    const draftRequest = { ...request, draftOwner: askOwner.draftId };
    const live = await deps.facts.load(request);
    if (live)
      return destinationFor(principal, live).kind === "live" ? live : deps.facts.load(draftRequest);
    const drafted = await deps.facts.load(draftRequest);
    return drafted && destinationFor(principal, drafted).kind === "draft" ? drafted : null;
  }

  async function loadListFor(
    principal: Principal,
    documentIds: readonly DocumentId[],
    draftViews: ReadonlyMap<DocumentId, TreeView> | undefined,
  ): Promise<Map<DocumentId, FileFacts>> {
    const agent = principal.agent;
    if (!agent) return deps.facts.loadList(documentIds, undefined, draftViews);
    if (agent.writeTarget)
      return deps.facts.loadList(documentIds, agent.writeTarget.draftId, draftViews);
    const askOwner = agentDraftForAsk(agent);
    if (!askOwner) return deps.facts.loadList(documentIds, undefined, draftViews);
    const owner = askOwner.draftId;
    const facts = await deps.facts.loadList(documentIds, undefined, draftViews);
    const onlyDraft = new Set<DocumentId>();
    const toDraft: DocumentId[] = [];
    for (const id of documentIds) {
      const fact = facts.get(id);
      if (!fact) {
        onlyDraft.add(id);
        toDraft.push(id);
      } else if (destinationFor(principal, fact).kind === "draft") {
        facts.delete(id);
        toDraft.push(id);
      }
    }
    if (toDraft.length === 0) return facts;
    const drafted = await deps.facts.loadList(toDraft, owner, draftViews);
    for (const [id, fact] of drafted) {
      if (!onlyDraft.has(id) || destinationFor(principal, fact).kind === "draft")
        facts.set(id, fact);
    }
    return facts;
  }
}

function atDestination(facts: FileFacts, destination: FileDestination): boolean {
  return destination.kind === "live" || facts.draftOwner?.draftId === destination.draftId;
}

async function refreshPrincipal(
  principal: Principal,
  readChain: (threadId: ThreadId) => Promise<AgentChain>,
): Promise<Principal> {
  const caller = principal.agent?.chain[0];
  if (!principal.agent || !caller) return principal;
  return { ...principal, agent: { ...principal.agent, chain: await readChain(caller.threadId) } };
}

function allows(result: FileDecision, need: FileNeed): boolean {
  return need === "command" ? result.command : atLeast(result.level, need);
}

function mint<N extends FileNeed>(
  principal: Principal,
  facts: FileFacts,
  result: FileDecision,
  need: FileNeed,
): FileGrant<N> {
  return { principal, facts, destination: result.destination, need } as unknown as FileGrant<N>;
}

function denied(facts: FileFacts, result: FileDecision): FileAccessDenied {
  return {
    denied: true,
    target: facts.target,
    reason: result.limitedBy ?? "not_found",
    level: result.level,
    facts,
    destination: result.destination,
  };
}

function notFound(target: FileTarget): FileAccessDenied {
  return {
    denied: true,
    target,
    reason: "not_found",
    level: "none",
    facts: null,
    destination: null,
  };
}
