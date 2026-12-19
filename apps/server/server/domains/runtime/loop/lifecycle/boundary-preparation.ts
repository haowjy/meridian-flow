import type { ThreadId, TurnId } from "@meridian/contracts/runtime";
import type { Block, Thread, Turn } from "@meridian/contracts/threads";
import { nextTurnPosition } from "../../../threads/index.js";
import { contentForBlockInput, localBlockFromEvent } from "../block-helpers.js";
import { createLocalTurn } from "../controls/local-turn.js";
import { LOOP_RUNNER } from "../controls/thread-setup.js";
import type { InboxMessage } from "../ports.js";
import {
  formatInvokedSkills,
  isSkillBodyTurn,
  readActivatedSkillSlugs,
  SKILL_BODY_METADATA,
} from "../prompt/activated-skills.js";
import { loadUserSkillBody } from "../prompt/available-skills.js";
import type { InboxDrain } from "../prompt/inbox-context.js";
import {
  type PrepareRequestInput,
  prepareReferenceReads,
  prepareRequestContext,
} from "../prompt/request-preparation.js";
import type { OrchestratorDeps } from "./orchestrator.js";

type SkillBodyPreparation =
  | { kind: "none" }
  | { kind: "existing"; turn: Turn }
  | { kind: "created"; turn: Turn; block: Block };

async function prepareSkillBodies(input: {
  deps: OrchestratorDeps;
  threadId: ThreadId;
  invokingTurnId: TurnId;
  existingTurns: readonly Turn[];
  slugs: readonly string[];
  thread: Thread;
}): Promise<SkillBodyPreparation> {
  if (input.slugs.length === 0) return { kind: "none" };
  const existing = input.existingTurns.find(
    (turn) => turn.prevTurnId === input.invokingTurnId && isSkillBodyTurn(turn),
  );
  if (existing) return { kind: "existing", turn: existing };
  const invokingTurn = input.existingTurns.find((turn) => turn.id === input.invokingTurnId);
  if (!invokingTurn) throw new Error(`Skill invocation turn not found: ${input.invokingTurnId}`);
  const artifacts = await prepareSkillBodyTurn({
    ...input,
    invokingTurnPosition: invokingTurn.position,
  });
  return { kind: "created", turn: artifacts.turn, block: localBlockFromEvent(artifacts.block) };
}

export async function prepareSkillBodyTurn(input: {
  deps: OrchestratorDeps;
  thread: Thread;
  threadId: ThreadId;
  invokingTurnId: TurnId;
  invokingTurnPosition: number;
  slugs: readonly string[];
}) {
  const skills = await Promise.all(
    input.slugs.map((slug) =>
      loadUserSkillBody({
        thread: input.thread,
        slug,
        agentRevisions: input.deps.agentRevisions,
        agentCatalog: input.deps.agentCatalog,
      }),
    ),
  );
  const turn = createLocalTurn({
    threadId: input.threadId,
    position: nextTurnPosition({ position: input.invokingTurnPosition }),
    prevTurnId: input.invokingTurnId,
    role: "system",
    origin: "system",
    status: "complete",
    metadata: SKILL_BODY_METADATA,
  });
  const block = contentForBlockInput({
    id: turn.id,
    turnId: turn.id,
    blockType: "text",
    sequence: 0,
    textContent: formatInvokedSkills(skills),
    status: "complete",
  });
  return { turn, block };
}

export async function prepareAdoptedWriterTurn(input: {
  deps: OrchestratorDeps;
  thread: Thread;
  threadId: ThreadId;
  assistantTurnId: TurnId;
  turn: Turn;
  blocks: readonly Block[];
  existingTurns: readonly Turn[];
  existingBlocks: readonly Block[];
  creditedIds: () => readonly string[];
  signal?: AbortSignal;
}) {
  const workBinding = input.turn.workId
    ? { workId: input.turn.workId, draftId: input.turn.draftId }
    : undefined;
  const turns = [...input.existingTurns, input.turn];
  const references = await prepareReferenceReads({
    deps: input.deps,
    thread: input.thread,
    threadId: input.threadId,
    userTurnId: input.turn.id,
    assistantTurnId: input.assistantTurnId,
    turns,
    blocks: input.blocks,
    contextBlocks: [...input.existingBlocks, ...input.blocks],
    runner: LOOP_RUNNER,
    creditedIds: input.creditedIds,
    signal: input.signal,
    ...(workBinding ? { workBinding } : {}),
  });
  const skill = await prepareSkillBodies({
    deps: input.deps,
    thread: input.thread,
    threadId: input.threadId,
    invokingTurnId: input.turn.id,
    existingTurns: turns,
    slugs: readActivatedSkillSlugs(input.turn),
  });
  return {
    ...references,
    extraTurns:
      skill.kind === "created"
        ? [{ turn: skill.turn, blocks: [skill.block] }]
        : skill.kind === "existing"
          ? [{ turn: skill.turn, blocks: [] }]
          : [],
  };
}

type BoundaryRequestInput = Omit<PrepareRequestInput, "pinnedRequestTurnIds"> & {
  drain: Pick<InboxDrain, "turns" | "blocks">;
  outstanding: readonly InboxMessage[];
  retryReservedFor?: readonly string[];
};

export function prepareBoundaryRequest(input: BoundaryRequestInput) {
  const { drain, outstanding, retryReservedFor, ...context } = input;
  return prepareRequestContext({
    ...context,
    pinnedRequestTurnIds: new Set([
      ...outstanding.map(({ id }) => id),
      ...(retryReservedFor ?? []),
    ]),
    turns: [...context.turns, ...drain.turns],
    blocks: [...context.blocks, ...drain.blocks],
  });
}
