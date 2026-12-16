import type { DraftId } from "@meridian/contracts";
import { formatAddress } from "@meridian/contracts/address";
import { type AgentSelection, DEFAULT_AGENT_SLUG } from "@meridian/contracts/agents";
import type { HandoffSeedProps } from "@meridian/contracts/components";
import type { Thread } from "@meridian/contracts/protocol";
import type { ThreadId, TurnId, WorkId } from "@meridian/contracts/runtime";
import type { ThreadOverrides } from "@meridian/contracts/threads";
import { NO_OVERRIDES, readMcpChangeLog } from "@meridian/contracts/threads";
import type { AiWriteMode } from "@meridian/contracts/works";
import { canViewChat } from "../../../shared/space-visibility.js";
import type {
  AgentRevisionBinding,
  AgentRevisionStore,
  BoundAgentCatalog,
} from "../../packages/index.js";
import { AgentSelectionError, canStartChat } from "../../packages/index.js";
import {
  type ProjectRepository,
  requireSpaceRole,
  type WorkRepository,
} from "../../projects/index.js";
import type { EventJournalWriter } from "../ports/event-journal.js";
import type { HandoffSeedRenderer } from "../ports/handoff-seed-renderer.js";
import type { InternalThreadRepositories, ThreadMediaInclusion } from "../ports/repositories.js";
import { createBoundConversation } from "./bound-conversation.js";
import { bakeAt, bakeInEffect } from "./prompt-epochs.js";
import { projectMediaInclusionDecision } from "./read-model-projector.js";
import { loadThreadConversationContext } from "./thread-conversation-context.js";
import { derivationSeedMetadata, handoffSeedMetadata } from "./turn-metadata.js";

export interface ThreadAgentSwapDeps {
  threads: InternalThreadRepositories["threads"];
  threadWorks: InternalThreadRepositories["threadWorks"];
  turns: InternalThreadRepositories["turns"];
  promptBakes: InternalThreadRepositories["promptBakes"];
  blocks: InternalThreadRepositories["blocks"];
  mediaInclusions: InternalThreadRepositories["mediaInclusions"];
  threadDocuments: InternalThreadRepositories["threadDocuments"];
  transaction: InternalThreadRepositories["transaction"];
  projects: Pick<ProjectRepository, "findForMember">;
  works: Pick<WorkRepository, "findNoWork">;
  agentCatalog: BoundAgentCatalog;
  agentRevisions: AgentRevisionStore;
  eventWriter: EventJournalWriter;
  effectiveWriteMode(threadId: ThreadId): Promise<AiWriteMode>;
}

export class SubagentDerivationError extends Error {
  constructor(
    readonly threadId: string,
    readonly derivation: "fork" | "handoff",
  ) {
    const verb = { fork: "forked", handoff: "handed off" }[derivation];
    super(`A subagent thread cannot be ${verb}`);
    this.name = "SubagentDerivationError";
  }
}

export class DerivedThreadConflictError extends Error {
  constructor() {
    super("The requested derivation ID is already in use");
    this.name = "DerivedThreadConflictError";
  }
}

export class DerivedSourceNotFoundError extends Error {
  constructor() {
    super("Source thread not found");
    this.name = "DerivedSourceNotFoundError";
  }
}

export type ForkCutoffErrorCode =
  | "turn_not_in_transcript"
  | "unsettled_history"
  | "answer_required"
  | "turn_not_actionable";

export class ForkCutoffError extends Error {
  constructor(
    readonly code: ForkCutoffErrorCode,
    readonly turnId: string | null,
  ) {
    super(
      {
        turn_not_in_transcript: `Derivation cutoff turn ${turnId} is not in the source's effective transcript`,
        unsettled_history: `Derivation cutoff turn ${turnId} has unsettled history`,
        answer_required: "Answer or skip the question first.",
        turn_not_actionable: `Derivation is not available at turn ${turnId}`,
      }[code],
    );
    this.name = "ForkCutoffError";
  }
}

export async function handoffThreadAgent(
  deps: ThreadAgentSwapDeps & { handoffSeedRenderer: HandoffSeedRenderer },
  input: {
    id: string;
    threadId: string;
    userId: string;
    originTurnId: string;
    agentSelection: AgentSelection;
    overrides: ThreadOverrides;
  },
): Promise<{ thread: Thread; created: boolean }> {
  const existing = await findExistingDerivationBeforeSourceLoad(deps, input, "handoff");
  if (existing) return { thread: existing, created: false };
  const source = await requireSourceThread(
    deps,
    await deps.threads.findById(input.threadId),
    input.userId,
    "handoff",
  );
  if (source.kind === "subagent") throw new SubagentDerivationError(source.id, "handoff");
  return deps.transaction(
    async () => {
      const lockedSource = await deps.threads.lockByIdIncludingDeleted(source.id as ThreadId);
      await requireSourceThread(deps, lockedSource, input.userId, "handoff");
      if (!lockedSource) throw new DerivedSourceNotFoundError();
      const existing = await findIdempotentDerivation(
        deps,
        lockedSource.projectId,
        input,
        "handoff",
      );
      if (existing) return { thread: existing, created: false };
      const cutoff = await requireDerivationCutoff(
        deps,
        lockedSource,
        input.originTurnId,
        "handoff",
      );
      const owner = await deps.threads.findByIdIncludingDeleted(cutoff.turn.threadId);
      if (!owner) throw new DerivedSourceNotFoundError();
      const workId = await requirePrimaryWorkId(deps, lockedSource.id, lockedSource.projectId);
      const binding = await resolveDerivedBinding(
        deps,
        lockedSource,
        input.userId,
        input.agentSelection,
      );
      const sameRevision =
        (binding.revision?.id ?? null) === lockedSource.agentDefinitionRevisionId;
      const inheritedBake = sameRevision ? await bakeInEffect(deps, lockedSource) : null;
      const result = await deps.threads.createDerivedPrimary({
        id: input.id as ThreadId,
        userId: lockedSource.userId,
        projectId: lockedSource.projectId,
        workId,
        aiWriteMode: await deps.effectiveWriteMode(lockedSource.id as ThreadId),
        source: owner,
        initialPromptBakeId: inheritedBake?.id ?? null,
        originType: "handoff",
        draftIntent: lockedSource.draftId
          ? { kind: "use", draftId: lockedSource.draftId }
          : { kind: "workDefault" },
        overrides: input.overrides,
        originTurnId: cutoff.turn.id as TurnId,
        title: `Handoff from ${lockedSource.title ?? "thread"}`,
      });
      if (!result.created)
        return {
          thread: requireIdempotentDerivation(
            result.thread,
            lockedSource.projectId,
            input,
            "handoff",
          ),
          created: false,
        };
      const target = await bindDerivedPrimary(deps, result.thread, workId, binding);
      await inheritEditingDocuments(deps, lockedSource, target);
      const { modelText } = await deps.handoffSeedRenderer.renderSeed({
        owner,
        cutoffTurn: cutoff.turn,
        destinationBinding: binding,
        inheritedBake,
      });
      const sourceRef = owner.ref ?? owner.id;
      const seedId = crypto.randomUUID();
      const completedAt = new Date().toISOString();
      const seed = await deps.turns.create({
        id: seedId,
        threadId: target.id,
        role: "system",
        origin: "system",
        status: "complete",
        completedAt,
        metadata: handoffSeedMetadata({
          sourceThreadId: owner.id,
          sourceRef,
          sourceTitle: owner.title,
          cutoffTurnId: cutoff.turn.id,
        }),
      });
      const props: HandoffSeedProps = {
        sourceThreadId: owner.id,
        sourceRef,
        sourceTitle: owner.title,
        cutoffTurnId: cutoff.turn.id,
        modelText,
      };
      const block = await deps.blocks.create({
        turnId: seed.id,
        blockType: "custom",
        sequence: 0,
        status: "complete",
        content: { kind: "handoff-seed", props },
      });
      await deps.eventWriter.appendEvent(target.id, { type: "turn.created", turn: seed });
      await deps.eventWriter.appendEvent(target.id, {
        type: "block.upserted",
        block: { ...block, status: block.status ?? "complete" },
      });
      if (lockedSource.visibility !== "space")
        await deps.eventWriter.appendEvent(lockedSource.id, {
          type: "agent.handoff",
          sourceThreadId: owner.id,
          targetThreadId: target.id,
          targetAgentSlug: binding.revision?.slug ?? null,
          originTurnId: cutoff.turn.id,
        });
      return { thread: target, created: true };
    },
    { label: "thread.handoff", projectId: source.projectId },
  );
}

export async function forkThreadAgent(
  deps: ThreadAgentSwapDeps,
  input: {
    id: string;
    draftId?: DraftId;
    threadId: string;
    userId: string;
    originTurnId: string;
    agentSelection?: AgentSelection;
  },
): Promise<{ thread: Thread; created: boolean }> {
  const existing = await findExistingDerivationBeforeSourceLoad(deps, input);
  if (existing) return { thread: existing, created: false };

  const source = await requireSourceThread(
    deps,
    await deps.threads.findById(input.threadId),
    input.userId,
    "fork",
  );
  if (source.kind === "subagent") throw new SubagentDerivationError(source.id, "fork");
  return deps.transaction(
    async () => {
      const lockedSource = await deps.threads.lockByIdIncludingDeleted(source.id as ThreadId);
      await requireSourceThread(deps, lockedSource, input.userId, "fork");
      if (!lockedSource) throw new DerivedSourceNotFoundError();
      const own = lockedSource.userId === input.userId;

      const existing = await findIdempotentDerivation(deps, lockedSource.projectId, input);
      if (existing) return { thread: existing, created: false };

      const cutoff = await requireDerivationCutoff(deps, lockedSource, input.originTurnId, "fork");
      const isMcpLog = readMcpChangeLog(lockedSource.metadata) !== null;
      const inheritedBake = own && !isMcpLog ? await bakeAt(deps, cutoff.turn) : null;
      const sourceWorkId = await requirePrimaryWorkId(
        deps,
        lockedSource.id,
        lockedSource.projectId,
      );
      const binding =
        own && !isMcpLog
          ? await resolveDerivedBinding(deps, lockedSource, input.userId)
          : await resolveCollaboratorBinding(
              deps,
              input.userId,
              lockedSource.projectId,
              input.agentSelection,
            );
      const result = await deps.threads.createDerivedPrimary({
        id: input.id as ThreadId,
        userId: input.userId,
        projectId: lockedSource.projectId,
        workId: sourceWorkId,
        aiWriteMode: own ? await deps.effectiveWriteMode(lockedSource.id as ThreadId) : "draft",
        source: lockedSource,
        originType: "fork",
        newLineage: !own || lockedSource.visibility === "space",
        draftIntent:
          own && lockedSource.draftId
            ? { kind: "use", draftId: lockedSource.draftId }
            : { kind: "workDefault" },
        overrides: own && !isMcpLog ? lockedSource.overrides : NO_OVERRIDES,
        originTurnId: cutoff.turn.id as TurnId,
        title: `Fork from ${lockedSource.title ?? "thread"}`,
        initialPromptBakeId: inheritedBake?.id ?? null,
      });
      if (!result.created) {
        return {
          thread: requireIdempotentDerivation(result.thread, lockedSource.projectId, input),
          created: false,
        };
      }
      const target = await bindDerivedPrimary(deps, result.thread, sourceWorkId, binding);
      const inheritedBlockIds = new Set(cutoff.blocks.map((block) => block.id));
      const turnOrder = new Map(cutoff.turns.map((turn, index) => [turn.id, index]));
      const decisionsAtCutoff: ThreadMediaInclusion[] = [];
      for (const decision of own
        ? await deps.mediaInclusions.listByThread(lockedSource.id as ThreadId)
        : []) {
        const rank = turnOrder.get(decision.decisionTurnId);
        if (!inheritedBlockIds.has(decision.blockId) || rank === undefined) continue;
        decisionsAtCutoff.push(decision);
      }
      decisionsAtCutoff.sort(
        (left, right) =>
          (turnOrder.get(left.decisionTurnId) ?? -1) - (turnOrder.get(right.decisionTurnId) ?? -1),
      );
      for (const decision of decisionsAtCutoff) {
        const event = {
          type: "media.inclusion_decided" as const,
          threadId: target.id,
          blockId: decision.blockId,
          partIndex: decision.partIndex,
          decisionTurnId: decision.decisionTurnId,
          included: decision.included,
        };
        await projectMediaInclusionDecision(deps, event);
        await deps.eventWriter.appendEvent(target.id as ThreadId, event);
      }
      if (own) await inheritEditingDocuments(deps, lockedSource, target);
      const owner =
        (await deps.threads.findByIdIncludingDeleted(cutoff.turn.threadId)) ?? lockedSource;
      await seedSystemTurn(
        deps,
        target,
        `Forked conversation through turn ${cutoff.turn.id}.\n${continuesFromLine(owner.ref ?? owner.id)}`,
      );
      if (own && lockedSource.visibility !== "space")
        await deps.eventWriter.appendEvent(source.id as ThreadId, {
          type: "agent.fork",
          sourceThreadId: source.id,
          targetThreadId: target.id,
          targetAgentSlug: binding.revision?.slug ?? null,
          originTurnId: cutoff.turn.id,
        });
      return { thread: target, created: true };
    },
    { label: "thread.fork", projectId: source.projectId },
  );
}

async function resolveDerivedBinding(
  deps: ThreadAgentSwapDeps,
  source: Thread,
  userId: string,
  selection?: AgentSelection,
): Promise<AgentRevisionBinding> {
  const retained = await deps.agentRevisions.readThreadBinding(source.id);
  if (!retained) throw new Error("Source thread has no Agent binding");
  if (!selection || selection.definitionRevisionId === retained.revision?.id) {
    if (!retained.revision || !canStartChat(retained.revision.definition.metadata)) {
      throw new AgentSelectionError(retained.revision?.id ?? "generic subagent");
    }
    return retained;
  }
  const selected = await deps.agentCatalog.resolvePrimary(userId, selection, source.projectId);
  if (!selected.ok) throw new AgentSelectionError(selection.definitionRevisionId);
  return {
    revision: selected.revision,
    configuration: selected.configuration,
    invocationOverlay: null,
    invokedSkills: {},
  };
}

async function requireDerivationCutoff(
  deps: ThreadAgentSwapDeps,
  source: Thread,
  selectedTurnId: string,
  derivation: "fork" | "handoff",
): Promise<{
  turn: Awaited<ReturnType<typeof loadThreadConversationContext>>["turns"][number];
  turns: Awaited<ReturnType<typeof loadThreadConversationContext>>["turns"];
  blocks: Awaited<ReturnType<typeof loadThreadConversationContext>>["blocks"];
}> {
  const context = await loadThreadConversationContext(
    { threads: deps.threads, turns: deps.turns, blocks: deps.blocks },
    source,
  );
  const selectedIndex = context.turns.findIndex((turn) => turn.id === selectedTurnId);
  if (selectedIndex < 0) throw new ForkCutoffError("turn_not_in_transcript", selectedTurnId);
  const turns = context.turns.slice(0, selectedIndex + 1);
  if (
    turns.some(
      (turn) =>
        turn.status !== "complete" && turn.status !== "cancelled" && turn.status !== "error",
    )
  ) {
    if (turns.some((turn) => turn.status === "awaiting_answer"))
      throw new ForkCutoffError("answer_required", selectedTurnId);
    throw new ForkCutoffError("unsettled_history", selectedTurnId);
  }
  const selected = turns[selectedIndex];
  const actionable =
    derivation === "fork"
      ? selected.role === "assistant" ||
        (selected.role === "compaction" && selected.status === "complete")
      : selected.role === "assistant" ||
        (selected.role === "user" &&
          selected.origin === "writer" &&
          selected.status === "complete");
  if (!actionable) throw new ForkCutoffError("turn_not_actionable", selectedTurnId);
  const inheritedTurnIds = new Set(turns.map((turn) => turn.id));
  return {
    turn: selected,
    turns,
    blocks: context.blocks.filter((block) => inheritedTurnIds.has(block.turnId)),
  };
}

async function findIdempotentDerivation(
  deps: ThreadAgentSwapDeps,
  projectId: string,
  input: { id: string; userId: string },
  kind: "fork" | "handoff" = "fork",
): Promise<Thread | null> {
  const candidate = await deps.threads.findByIdIncludingDeleted(input.id as ThreadId);
  if (!candidate) return null;
  return requireIdempotentDerivation(candidate, projectId, input, kind);
}

function requireIdempotentDerivation(
  existing: Thread,
  projectId: string,
  input: { userId: string },
  kind: "fork" | "handoff" = "fork",
): Thread {
  if (
    existing.userId !== input.userId ||
    existing.projectId !== projectId ||
    existing.originType !== kind ||
    existing.kind !== "primary"
  ) {
    throw new DerivedThreadConflictError();
  }
  return existing;
}

async function findExistingDerivationBeforeSourceLoad(
  deps: ThreadAgentSwapDeps,
  input: { id: string; threadId: string; userId: string },
  kind: "fork" | "handoff" = "fork",
): Promise<Thread | null> {
  const candidate = await deps.threads.findByIdIncludingDeleted(input.id as ThreadId);
  if (!candidate) return null;

  const source = await deps.threads.findByIdIncludingDeleted(input.threadId as ThreadId);
  if (!source) throw new DerivedThreadConflictError();
  const existing = requireIdempotentDerivation(candidate, source.projectId, input, kind);
  await requireSpaceRole({ projects: deps.projects }, source.projectId, input.userId, "edit");
  return existing;
}

async function bindDerivedPrimary(
  deps: ThreadAgentSwapDeps,
  thread: Thread,
  membershipWorkId: WorkId,
  binding: AgentRevisionBinding,
): Promise<Thread> {
  const target = await createBoundConversation({
    transaction: deps.transaction,
    agentRevisions: deps.agentRevisions,
    ...binding,
    createThread: async () => thread,
    resolveWork: async (target) => {
      await deps.threadWorks.addMembership(
        target.id as ThreadId,
        membershipWorkId,
        true,
        target.projectId,
      );
      return membershipWorkId;
    },
  });
  for (const reference of Object.values(binding.invokedSkills)) {
    await deps.agentRevisions.recordInvokedSkill(target.id, reference);
  }
  return target;
}

async function requirePrimaryWorkId(
  deps: Pick<ThreadAgentSwapDeps, "threadWorks" | "works">,
  threadId: string,
  projectId: string,
): Promise<WorkId> {
  const membership = await deps.threadWorks.findPrimary(threadId as ThreadId);
  if (membership) return membership.workId;
  const noWork = await deps.works.findNoWork(projectId);
  if (!noWork) throw new Error("No Work is missing for this project");
  return noWork.id;
}

async function requireSourceThread(
  deps: ThreadAgentSwapDeps,
  thread: Thread | null,
  userId: string,
  derivation: "fork" | "handoff",
): Promise<Thread> {
  if (!thread || thread.deletedAt) throw new DerivedSourceNotFoundError();
  const project = await deps.projects.findForMember(thread.projectId, userId);
  const visible = canViewChat(
    { role: project?.role, userId },
    { visibility: thread.visibility, createdByUserId: thread.userId },
  );
  if (!visible || (derivation !== "fork" && thread.userId !== userId))
    throw new DerivedSourceNotFoundError();
  await requireSpaceRole(deps, thread.projectId, userId, "edit");
  return thread;
}

async function resolveCollaboratorBinding(
  deps: ThreadAgentSwapDeps,
  userId: string,
  projectId: string,
  selection?: AgentSelection,
): Promise<AgentRevisionBinding> {
  const selected = await deps.agentCatalog.resolvePrimary(userId, selection, projectId);
  if (!selected.ok)
    throw new AgentSelectionError(selection?.definitionRevisionId ?? DEFAULT_AGENT_SLUG);
  return {
    revision: selected.revision,
    configuration: selected.configuration,
    invocationOverlay: null,
    invokedSkills: {},
  };
}

async function inheritEditingDocuments(
  deps: ThreadAgentSwapDeps,
  source: Thread,
  target: Thread,
): Promise<void> {
  const documents = await deps.threadDocuments.listByThread(source.id as ThreadId);
  await Promise.all(
    documents
      .filter((document) => document.relationship === "editing")
      .map((document) =>
        deps.threadDocuments.attach(target.id as ThreadId, document.documentId, "editing"),
      ),
  );
}

export function continuesFromLine(sourceRef: string): string {
  const uploads = formatAddress({ mount: { kind: "uploads", chatRef: sourceRef }, path: "" });
  return `Continues from ${sourceRef}. Source uploads: ${uploads}.`;
}

async function seedSystemTurn(deps: ThreadAgentSwapDeps, thread: Thread, text: string) {
  const turn = await deps.turns.create({
    threadId: thread.id as ThreadId,
    role: "system",
    origin: "system",
    status: "complete",
    metadata: derivationSeedMetadata("fork"),
  });
  await deps.blocks.create({
    turnId: turn.id,
    blockType: "text",
    sequence: 0,
    textContent: text,
    content: { text },
    status: "complete",
  });
}
